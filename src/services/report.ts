import { getDatabase } from '../database';
import type { DailyReport, HighwayReportStat, OverallStats, EventType } from '../types';
import { generateId, getCurrentTimeISO, formatDateOnly, getStartOfDay, getEndOfDay, parseJSONSafe } from '../utils/common';
import { pushMessage } from './websocket';
import cron from 'node-cron';

export function generateDailyReport(reportDate?: string, area?: string): DailyReport {
  const db = getDatabase();
  const targetDate = reportDate || formatDateOnly(new Date());
  const dayStart = getStartOfDay(new Date(targetDate + 'T00:00:00')).toISOString();
  const dayEnd = getEndOfDay(new Date(targetDate + 'T00:00:00')).toISOString();

  const highways = db.prepare('SELECT id, name FROM highways ORDER BY id').all() as { id: string; name: string }[];
  const highwayStats: HighwayReportStat[] = [];

  for (const h of highways) {
    const events = db.prepare(`
      SELECT event_type, severity, detected_at, id FROM detected_events
      WHERE highway_id = ? AND detected_at >= ? AND detected_at <= ?
    `).all(h.id, dayStart, dayEnd) as any[];

    const workOrders = db.prepare(`
      SELECT wo.*, dr.arrived_at, dr.completed_at, dr.traffic_restored_at
      FROM work_orders wo
      LEFT JOIN disposal_results dr ON wo.id = dr.work_order_id
      WHERE wo.highway_id = ? AND wo.created_at >= ? AND wo.created_at <= ?
    `).all(h.id, dayStart, dayEnd) as any[];

    const eventBreakdown: Record<string, number> = {};
    for (const e of events) {
      eventBreakdown[e.event_type] = (eventBreakdown[e.event_type] || 0) + 1;
    }

    const completedOrders = workOrders.filter(wo => wo.status === 'completed');

    const responseTimes = completedOrders
      .filter(wo => wo.assigned_at && wo.arrived_at)
      .map(wo => (new Date(wo.arrived_at).getTime() - new Date(wo.assigned_at).getTime()) / 60000);

    const disposalTimes = completedOrders
      .filter(wo => wo.arrived_at && wo.completed_at)
      .map(wo => (new Date(wo.completed_at).getTime() - new Date(wo.arrived_at).getTime()) / 60000);

    const restorationTimes = completedOrders
      .filter(wo => wo.traffic_restored_at)
      .map(wo => (new Date(wo.traffic_restored_at).getTime() - new Date(wo.detected_at || wo.created_at).getTime()) / 60000);

    const hazards = db.prepare(`
      SELECT COUNT(*) as cnt FROM risk_hazards
      WHERE highway_id = ? AND created_at >= ? AND created_at <= ? AND risk_level = 'high'
    `).get(h.id, dayStart, dayEnd) as { cnt: number };

    highwayStats.push({
      highwayId: h.id,
      highwayName: h.name,
      eventCount: events.length,
      eventBreakdown,
      avgResponseTime: responseTimes.length > 0 ? round2(avg(responseTimes)) : 0,
      avgDisposalTime: disposalTimes.length > 0 ? round2(avg(disposalTimes)) : 0,
      avgTrafficRestorationTime: restorationTimes.length > 0 ? round2(avg(restorationTimes)) : 0,
      workOrderCount: workOrders.length,
      completedWorkOrders: completedOrders.length,
      riskHazardsIdentified: hazards.cnt
    });
  }

  const allEvents = highwayStats.reduce((s, h) => s + h.eventCount, 0);
  const allWO = highwayStats.reduce((s, h) => s + h.workOrderCount, 0);
  const allCompleted = highwayStats.reduce((s, h) => s + h.completedWorkOrders, 0);
  const validHighwaysForAvg = (field: keyof HighwayReportStat) =>
    highwayStats.filter(h => (h[field] as number) > 0);

  const billsRow = db.prepare(`
    SELECT COALESCE(SUM(total_amount), 0) as total
    FROM bills WHERE created_at >= ? AND created_at <= ?
  `).get(dayStart, dayEnd);

  const bills = { total: (billsRow && (billsRow.total !== undefined && billsRow.total !== null)) ? billsRow.total : 0 };

  const hazardsRow = db.prepare(`
    SELECT COUNT(*) as cnt FROM risk_hazards
    WHERE created_at >= ? AND created_at <= ? AND risk_level = 'high'
  `).get(dayStart, dayEnd);

  const totalHazards = { cnt: (hazardsRow && hazardsRow.cnt !== undefined) ? hazardsRow.cnt : 0 };

  const overallStats: OverallStats = {
    totalEvents: allEvents,
    totalWorkOrders: allWO,
    completionRate: allWO > 0 ? round2((allCompleted / allWO) * 100) : 0,
    avgResponseTime: avgField(highwayStats, 'avgResponseTime'),
    avgDisposalTime: avgField(highwayStats, 'avgDisposalTime'),
    avgTrafficRestorationTime: avgField(highwayStats, 'avgTrafficRestorationTime'),
    totalBillsAmount: round2(bills.total),
    highRiskHazards: totalHazards.cnt
  };

  const reportId = generateId('RPT');
  const now = getCurrentTimeISO();

  db.prepare(`
    INSERT OR REPLACE INTO daily_reports (
      id, report_date, area, highway_stats, overall_stats, generated_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    reportId,
    targetDate,
    area || null,
    JSON.stringify(highwayStats),
    JSON.stringify(overallStats),
    now
  );

  pushMessage({
    type: 'report',
    action: 'created',
    data: {
      id: reportId,
      reportDate: targetDate,
      area,
      summary: {
        totalEvents: allEvents,
        totalWorkOrders: allWO,
        completionRate: overallStats.completionRate,
        totalBillsAmount: overallStats.totalBillsAmount,
        highRiskHazards: overallStats.highRiskHazards
      }
    },
    recipients: ['operation_management']
  });

  console.log(`[报表] 日报 ${targetDate} 已生成: ${reportId}, 事件 ${allEvents} 起, 工单 ${allWO} 个`);

  return {
    id: reportId,
    reportDate: targetDate,
    area,
    highwayStats,
    overallStats,
    generatedAt: new Date(now)
  };
}

function avg(arr: number[]): number {
  if (arr.length === 0) return 0;
  return arr.reduce((s, v) => s + v, 0) / arr.length;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function avgField(stats: HighwayReportStat[], field: 'avgResponseTime' | 'avgDisposalTime' | 'avgTrafficRestorationTime'): number {
  const valid = stats.filter(s => s[field] > 0);
  if (valid.length === 0) return 0;
  return round2(valid.reduce((s, h) => s + h[field], 0) / valid.length);
}

export function getReportById(id: string): DailyReport | null {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM daily_reports WHERE id = ?').get(id) as any;
  if (!row) return null;
  const defaultOverallStats: OverallStats = {
    totalEvents: 0, totalWorkOrders: 0, completionRate: 0,
    avgResponseTime: 0, avgDisposalTime: 0, avgTrafficRestorationTime: 0,
    totalBillsAmount: 0, highRiskHazards: 0
  };
  return {
    id: row.id,
    reportDate: row.report_date,
    area: row.area,
    highwayStats: parseJSONSafe(row.highway_stats, [] as HighwayReportStat[]),
    overallStats: parseJSONSafe(row.overall_stats, defaultOverallStats),
    generatedAt: new Date(row.generated_at)
  };
}

export function getReportByDate(date: string, area?: string): DailyReport | null {
  const db = getDatabase();
  const row = area
    ? db.prepare('SELECT * FROM daily_reports WHERE report_date = ? AND area = ?').get(date, area) as any
    : db.prepare('SELECT * FROM daily_reports WHERE report_date = ? AND area IS NULL').get(date) as any;
  if (!row) return null;
  const defaultOverallStats: OverallStats = {
    totalEvents: 0, totalWorkOrders: 0, completionRate: 0,
    avgResponseTime: 0, avgDisposalTime: 0, avgTrafficRestorationTime: 0,
    totalBillsAmount: 0, highRiskHazards: 0
  };
  return {
    id: row.id,
    reportDate: row.report_date,
    area: row.area,
    highwayStats: parseJSONSafe(row.highway_stats, [] as HighwayReportStat[]),
    overallStats: parseJSONSafe(row.overall_stats, defaultOverallStats),
    generatedAt: new Date(row.generated_at)
  };
}

export function listReports(params: {
  startDate?: string;
  endDate?: string;
  area?: string;
  page?: number;
  pageSize?: number;
} = {}): { list: any[]; total: number } {
  const db = getDatabase();
  const conditions: string[] = [];
  const values: any[] = [];

  if (params.startDate) {
    conditions.push('report_date >= ?');
    values.push(params.startDate);
  }
  if (params.endDate) {
    conditions.push('report_date <= ?');
    values.push(params.endDate);
  }
  if (params.area) {
    conditions.push('area = ?');
    values.push(params.area);
  }

  const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';
  const countRow = db.prepare(`SELECT COUNT(*) as cnt FROM daily_reports ${whereClause}`).get(...values) as { cnt: number };

  const page = params.page || 1;
  const pageSize = params.pageSize || 30;
  const offset = (page - 1) * pageSize;

  const rows = db.prepare(`
    SELECT * FROM daily_reports ${whereClause}
    ORDER BY report_date DESC
    LIMIT ? OFFSET ?
  `).all(...values, pageSize, offset) as any[];

  const list = rows.map(row => ({
    id: row.id,
    reportDate: row.report_date,
    area: row.area,
    highwayStats: parseJSONSafe(row.highway_stats, []),
    overallStats: parseJSONSafe(row.overall_stats, {}),
    generatedAt: row.generated_at
  }));

  return { list, total: countRow.cnt };
}

export function exportReportCSV(date: string, area?: string): string {
  const report = getReportByDate(date, area);
  if (!report) return '';

  let csv = '\ufeff';
  csv += `高速公路运营日报,${report.reportDate}\n`;
  if (report.area) csv += `区域,${report.area}\n`;
  csv += `生成时间,${report.generatedAt}\n\n`;

  csv += '=== 总体统计 ===\n';
  const o = report.overallStats;
  csv += `事件总数,${o.totalEvents}\n`;
  csv += `工单总数,${o.totalWorkOrders}\n`;
  csv += `工单完成率(%),${o.completionRate}\n`;
  csv += `平均响应时长(分钟),${o.avgResponseTime}\n`;
  csv += `平均处置时长(分钟),${o.avgDisposalTime}\n`;
  csv += `平均交通恢复时间(分钟),${o.avgTrafficRestorationTime}\n`;
  csv += `账单总金额(元),${o.totalBillsAmount}\n`;
  csv += `高风险隐患数,${o.highRiskHazards}\n\n`;

  csv += '=== 分路段统计 ===\n';
  csv += '路段ID,路段名称,事件数,异常停车,行人闯入,交通事故,车辆故障,路面损坏,交通拥堵,恶劣天气,平均响应时长(分),平均处置时长(分),交通恢复时间(分),工单数,已完成工单数,高风险隐患\n';

  for (const h of report.highwayStats) {
    const eb = h.eventBreakdown;
    csv += `${h.highwayId},${h.highwayName},${h.eventCount},`;
    csv += `${eb.abnormal_parking || 0},${eb.pedestrian_intrusion || 0},${eb.traffic_accident || 0},`;
    csv += `${eb.vehicle_breakdown || 0},${eb.road_damage || 0},${eb.congestion || 0},${eb.weather_hazard || 0},`;
    csv += `${h.avgResponseTime},${h.avgDisposalTime},${h.avgTrafficRestorationTime},`;
    csv += `${h.workOrderCount},${h.completedWorkOrders},${h.riskHazardsIdentified}\n`;
  }

  return csv;
}

export function exportReportJSON(date: string, area?: string): string {
  const report = getReportByDate(date, area);
  if (!report) return '{}';
  return JSON.stringify(report, null, 2);
}

export function initScheduledReports(): void {
  cron.schedule('0 0 2 * * *', () => {
    console.log('[定时任务] 开始生成每日运营报表...');
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const dateStr = formatDateOnly(yesterday);
    try {
      generateDailyReport(dateStr);
    } catch (e) {
      console.error('[定时任务] 报表生成失败:', e);
    }
  }, {
    scheduled: true,
    timezone: 'Asia/Shanghai'
  });

  console.log('[定时任务] 每日报表任务已注册 (每天02:00执行)');
}

export function listRescueUnits(params: {
  highwayId?: string;
  type?: string;
  availableOnly?: boolean;
} = {}): any[] {
  const db = getDatabase();
  const conditions: string[] = [];
  const values: any[] = [];

  if (params.highwayId) {
    conditions.push('highway_id = ?');
    values.push(params.highwayId);
  }
  if (params.type) {
    conditions.push('type = ?');
    values.push(params.type);
  }
  if (params.availableOnly) {
    conditions.push('available_vehicles > 0');
  }

  const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';

  return db.prepare(`
    SELECT * FROM rescue_units ${whereClause}
    ORDER BY highway_id, type, base_mileage
  `).all(...values);
}

export function listHighways(): any[] {
  const db = getDatabase();
  return db.prepare('SELECT * FROM highways ORDER BY id').all();
}

export function listVMSBoards(highwayId?: string): any[] {
  const db = getDatabase();
  if (highwayId) {
    return db.prepare('SELECT * FROM vms_boards WHERE highway_id = ? ORDER BY mileage').all(highwayId);
  }
  return db.prepare('SELECT * FROM vms_boards ORDER BY highway_id, mileage').all();
}
