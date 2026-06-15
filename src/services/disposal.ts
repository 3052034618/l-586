import { getDatabase } from '../database';
import type { DisposalResult, ReviewRecord, EventType, SeverityLevel } from '../types';
import { generateId, getCurrentTimeISO, parseJSONSafe, minutesBetween, formatDateOnly, getDateDaysAgo } from '../utils/common';
import { pushMessage } from './websocket';
import { updateWorkOrderStatus, getWorkOrderById } from './workorder';
import { generateBill } from './billing';
import { cancelControlPlan } from './controlPlan';

export function submitDisposalResult(data: any): { success: boolean; disposalId: number; billIds: string[] } {
  const db = getDatabase();
  const now = getCurrentTimeISO();

  const workOrder = getWorkOrderById(data.workOrderId);
  if (!workOrder) {
    throw new Error('工单不存在');
  }

  const result = db.prepare(`
    INSERT INTO disposal_results (
      work_order_id, event_id, unit_id, arrived_at, completed_at,
      disposal_measures, personnel_count, vehicle_count, injuries, fatalities,
      towed_vehicles, road_condition, traffic_restored, traffic_restored_at,
      photos, remarks, operator_name
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    data.workOrderId,
    workOrder.event_id,
    data.unitId,
    data.arrivedAt || now,
    data.completedAt || now,
    data.disposalMeasures ? JSON.stringify(data.disposalMeasures) : null,
    data.personnelCount || 0,
    data.vehicleCount || 0,
    data.injuries || 0,
    data.fatalities || 0,
    data.towedVehicles ? JSON.stringify(data.towedVehicles) : null,
    data.roadCondition || '正常',
    data.trafficRestored ? 1 : 0,
    data.trafficRestoredAt || null,
    data.photos ? JSON.stringify(data.photos) : null,
    data.remarks || '',
    data.operatorName || ''
  );

  updateWorkOrderStatus(data.workOrderId, 'completed');

  if (data.trafficRestored) {
    const cpRow = db.prepare('SELECT id FROM control_plans WHERE work_order_id = ? AND status = ?').get(data.workOrderId, 'active') as any;
    if (cpRow) {
      cancelControlPlan(cpRow.id);
    }
  }

  db.prepare(`
    UPDATE detected_events SET status = 'resolved' WHERE id = ?
  `).run(workOrder.event_id);

  const billIds: string[] = [];
  for (const assigned of workOrder.assignedUnits || []) {
    const billId = generateBill(
      data.workOrderId,
      workOrder.event_id,
      assigned,
      {
        arrivedAt: data.arrivedAt || now,
        completedAt: data.completedAt || now,
        travelDistanceKm: assigned.distanceKm * 2,
        towedVehicles: data.towedVehicles || [],
        personnelCount: data.personnelCount || 0
      }
    );
    billIds.push(billId);
  }

  generateReviewRecord(workOrder.event_id, {
    workOrderId: data.workOrderId,
    eventType: workOrder.event_type,
    severity: workOrder.severity,
    highwayId: workOrder.highway_id,
    direction: workOrder.direction,
    mileage: workOrder.mileage,
    arrivedAt: data.arrivedAt || now,
    completedAt: data.completedAt || now,
    trafficRestored: data.trafficRestored,
    trafficRestoredAt: data.trafficRestoredAt
  });

  pushMessage({
    type: 'work_order',
    action: 'completed',
    data: {
      id: data.workOrderId,
      eventId: workOrder.event_id,
      disposalResult: {
        arrivedAt: data.arrivedAt,
        completedAt: data.completedAt,
        trafficRestored: data.trafficRestored,
        disposalMeasures: data.disposalMeasures
      },
      billIds
    },
    recipients: ['road_admin', 'traffic_police', 'operation_management', `unit:${data.unitId}`]
  });

  return {
    success: true,
    disposalId: result.lastInsertRowid as number,
    billIds
  };
}

function generateReviewRecord(eventId: string, context: any): string {
  const db = getDatabase();
  const recordId = generateId('REV');
  const now = getCurrentTimeISO();

  const disposalDuration = minutesBetween(context.arrivedAt, context.completedAt);
  const historicalEvents = findSimilarHistoricalEvents(
    context.highwayId,
    context.direction,
    context.mileage,
    context.eventType,
    eventId
  );

  const historicalComparison = historicalEvents.map(evt => {
    const evtDisposalDuration = evt.disposal_duration;
    const evtTrafficTime = evt.traffic_restoration_time;
    let notes = '';
    if (evtDisposalDuration) {
      if (disposalDuration > evtDisposalDuration * 1.2) {
        notes = '本次处置时长高于历史平均，建议分析原因';
      } else if (disposalDuration < evtDisposalDuration * 0.8) {
        notes = '本次处置效率优于历史平均';
      } else {
        notes = '处置时长与历史平均相当';
      }
    }
    return {
      similarEventId: evt.id,
      similarity: calculateSimilarity(evt, context),
      eventAt: evt.detected_at,
      disposalDuration: evtDisposalDuration,
      trafficRestorationTime: evtTrafficTime,
      comparisonNotes: notes
    };
  });

  const avgDisposal = historicalEvents.length > 0
    ? historicalEvents.reduce((s, e) => s + (e.disposal_duration || 0), 0) / historicalEvents.length
    : disposalDuration;

  const rootCauseAnalysis = generateRootCauseAnalysis(
    context.eventType,
    historicalEvents,
    disposalDuration,
    avgDisposal
  );

  const improvementSuggestions = generateSuggestions(
    context.eventType,
    historicalComparison,
    disposalDuration,
    avgDisposal
  );

  const lessonsLearned = generateLessons(context.eventType, context.severity);

  db.prepare(`
    INSERT INTO review_records (
      id, event_id, event_type, highway_id, direction, mileage,
      historical_comparison, root_cause_analysis, improvement_suggestions,
      lessons_learned, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    recordId,
    eventId,
    context.eventType,
    context.highwayId,
    context.direction,
    context.mileage,
    JSON.stringify(historicalComparison),
    rootCauseAnalysis,
    JSON.stringify(improvementSuggestions),
    JSON.stringify(lessonsLearned),
    now
  );

  console.log(`[复盘] 事件 ${eventId} 复盘记录已生成: ${recordId}, 对比历史事件 ${historicalComparison.length} 起`);
  return recordId;
}

function findSimilarHistoricalEvents(
  highwayId: string,
  direction: string,
  mileage: number,
  eventType: EventType,
  excludeEventId: string
): any[] {
  const db = getDatabase();
  const startDate = getDateDaysAgo(90);
  const toleranceKm = 5;

  const rows = db.prepare(`
    SELECT de.*, dr.arrived_at, dr.completed_at, dr.traffic_restored_at,
           (JULIANDAY(dr.completed_at) - JULIANDAY(dr.arrived_at)) * 24 * 60 as disposal_duration,
           CASE WHEN dr.traffic_restored_at IS NOT NULL
                THEN (JULIANDAY(dr.traffic_restored_at) - JULIANDAY(de.detected_at)) * 24 * 60
                ELSE NULL END as traffic_restoration_time
    FROM detected_events de
    LEFT JOIN disposal_results dr ON de.id = dr.event_id
    WHERE de.highway_id = ?
      AND de.event_type = ?
      AND de.id != ?
      AND de.detected_at >= ?
      AND ABS(de.mileage - ?) <= ?
    ORDER BY de.detected_at DESC
    LIMIT 10
  `).all(highwayId, eventType, excludeEventId, startDate.toISOString(), mileage, toleranceKm) as any[];

  return rows;
}

function calculateSimilarity(evt: any, ctx: any): number {
  let score = 0;
  if (evt.event_type === ctx.eventType) score += 30;
  if (Math.abs((evt.mileage || 0) - (ctx.mileage || 0)) <= 1) score += 25;
  else if (Math.abs((evt.mileage || 0) - (ctx.mileage || 0)) <= 3) score += 15;
  if (evt.direction === ctx.direction) score += 15;
  if (evt.severity === ctx.severity) score += 20;
  else score += 10;
  return Math.min(100, score);
}

function generateRootCauseAnalysis(
  eventType: EventType,
  historicalEvents: any[],
  disposalDuration: number,
  avgDisposal: number
): string {
  const causes: string[] = [];

  const sameTypeCount = historicalEvents.filter(e => e.event_type === eventType).length;

  switch (eventType) {
    case 'vehicle_breakdown':
      causes.push('车辆故障为主要诱因');
      if (sameTypeCount >= 3) causes.push('该路段车辆故障频发，建议检查路面状况');
      break;
    case 'traffic_accident':
      causes.push('交通事故可能由车速过快、跟车距离不足引起');
      if (sameTypeCount >= 2) causes.push('事故高发路段，建议增设警示标志');
      break;
    case 'abnormal_parking':
      causes.push('驾驶员应急处置不当或车辆突发故障');
      break;
    case 'pedestrian_intrusion':
      causes.push('行人非法进入高速公路，可能存在护栏缺口或隔离设施不完善');
      if (sameTypeCount >= 2) causes.push('需重点排查沿线防护设施完整性');
      break;
    case 'road_damage':
      causes.push('路面损坏可能与超载车辆、长期磨损或施工质量有关');
      break;
    default:
      causes.push('需结合现场情况进一步分析事件起因');
  }

  if (disposalDuration > avgDisposal * 1.3) {
    causes.push(`本次处置耗时${disposalDuration.toFixed(0)}分钟，超过历史平均${avgDisposal.toFixed(0)}分钟，建议优化响应流程`);
  }

  return causes.join('；');
}

function generateSuggestions(
  eventType: EventType,
  comparisons: any[],
  disposalDuration: number,
  avgDisposal: number
): string[] {
  const suggestions: string[] = [];

  const slowDisposals = comparisons.filter(c => c.disposalDuration && disposalDuration > c.disposalDuration * 1.2);
  if (slowDisposals.length > 0) {
    suggestions.push(`本次处置效率低于${slowDisposals.length}起同类历史事件，建议分析延误环节`);
  }

  switch (eventType) {
    case 'pedestrian_intrusion':
      suggestions.push('加强沿线护栏、隔离网等防护设施的日常巡查');
      suggestions.push('在附近村庄、出入口设置禁止进入的宣传标识');
      break;
    case 'vehicle_breakdown':
      suggestions.push('合理增设临时紧急停车带和港湾式停靠站');
      suggestions.push('增加救援车辆在该区域的巡逻频次');
      break;
    case 'traffic_accident':
      suggestions.push('评估该路段限速值的合理性，必要时调整');
      suggestions.push('增设减速带、警示标志等安全设施');
      suggestions.push('在易发生事故区域增加路面监控密度');
      break;
    case 'road_damage':
      suggestions.push('尽快安排养护部门进行路面修复');
      suggestions.push('加强超限超载车辆治理');
      break;
    case 'abnormal_parking':
      suggestions.push('完善应急停车指引标识');
      suggestions.push('通过情报板提前提醒驾驶员注意应急车道使用规定');
      break;
  }

  if (comparisons.length >= 3) {
    suggestions.push('建议定期对该路段同类事件进行专题分析，形成长效治理机制');
  }

  return suggestions;
}

function generateLessons(eventType: EventType, severity: SeverityLevel): string[] {
  const lessons: string[] = [];

  lessons.push('事件检测的及时性对减少次生事故至关重要');
  lessons.push('工单分配的智能化可显著提升响应效率');

  if (severity === 'high' || severity === 'critical') {
    lessons.push('高等级事件需第一时间启动多部门联动机制');
    lessons.push('临时交通管制方案的快速发布可有效减少拥堵影响');
  }

  return lessons;
}

export function getReviewByEventId(eventId: string): any {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM review_records WHERE event_id = ? ORDER BY created_at DESC LIMIT 1').get(eventId) as any;
  if (!row) return null;

  return {
    ...row,
    historicalComparison: parseJSONSafe(row.historical_comparison, []),
    improvementSuggestions: parseJSONSafe(row.improvement_suggestions, []),
    lessonsLearned: parseJSONSafe(row.lessons_learned, [])
  };
}

export function getDisposalByWorkOrderId(workOrderId: string): any {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM disposal_results WHERE work_order_id = ?').get(workOrderId) as any;
  if (!row) return null;

  return {
    ...row,
    disposalMeasures: parseJSONSafe(row.disposal_measures, []),
    towedVehicles: parseJSONSafe(row.towed_vehicles, []),
    photos: parseJSONSafe(row.photos, [])
  };
}

export function listRiskHazards(params: {
  highwayId?: string;
  status?: string;
  riskLevel?: string;
  eventType?: EventType;
} = {}): { list: any[]; total: number } {
  const db = getDatabase();
  const conditions: string[] = [];
  const values: any[] = [];

  if (params.highwayId) {
    conditions.push('highway_id = ?');
    values.push(params.highwayId);
  }
  if (params.status) {
    conditions.push('status = ?');
    values.push(params.status);
  }
  if (params.riskLevel) {
    conditions.push('risk_level = ?');
    values.push(params.riskLevel);
  }
  if (params.eventType) {
    conditions.push('event_type = ?');
    values.push(params.eventType);
  }

  const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';
  const countRow = db.prepare(`SELECT COUNT(*) as cnt FROM risk_hazards ${whereClause}`).get(...values) as { cnt: number };

  const rows = db.prepare(`
    SELECT * FROM risk_hazards ${whereClause}
    ORDER BY
      CASE risk_level WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
      occurrence_count DESC,
      created_at DESC
  `).all(...values) as any[];

  const list = rows.map(row => ({
    ...row,
    notifiedDepartments: parseJSONSafe(row.notified_departments, []),
    location: {
      highwayId: row.highway_id,
      highwayName: row.highway_name,
      direction: row.direction,
      mileage: row.mileage,
      latitude: row.latitude,
      longitude: row.longitude
    }
  }));

  return { list, total: countRow.cnt };
}

export function resolveRiskHazard(id: string, maintenanceNote: string): boolean {
  const db = getDatabase();
  const now = getCurrentTimeISO();
  const result = db.prepare(`
    UPDATE risk_hazards
    SET status = 'resolved', maintenance_note = ?, resolved_at = ?
    WHERE id = ? AND status != 'resolved'
  `).run(maintenanceNote, now, id);

  if (result.changes > 0) {
    pushMessage({
      type: 'hazard',
      action: 'completed',
      data: { id, maintenanceNote, resolvedAt: now },
      recipients: ['operation_management', 'road_admin']
    });
    return true;
  }
  return false;
}
