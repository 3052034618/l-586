import { getDatabase } from '../database';
import type { ControlPlan, ControlMeasure, ControlType, SeverityLevel, EventType, Location, TrafficCondition } from '../types';
import { generateId, getCurrentTimeISO, parseJSONSafe, addMinutes } from '../utils/common';
import { pushMessage } from './websocket';

interface EventInfo {
  eventType: EventType;
  severity: SeverityLevel;
  location: Location;
  description: string;
  trafficCondition: TrafficCondition;
  detectedAt: string;
}

export function generateControlPlan(eventId: string, workOrderId: string, info: EventInfo): string {
  const db = getDatabase();

  const measures = buildControlMeasures(info);
  const vmsMessages = generateVMSMessages(info, measures);

  const planId = generateId('CP');
  const now = getCurrentTimeISO();
  const effectiveFrom = now;
  const effectiveTo = addMinutes(new Date(), 120).toISOString();

  db.prepare(`
    INSERT INTO control_plans (
      id, event_id, work_order_id, measures, effective_from, effective_to,
      status, generated_at, published_to, vms_messages
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    planId,
    eventId,
    workOrderId,
    JSON.stringify(measures),
    effectiveFrom,
    effectiveTo,
    'active',
    now,
    JSON.stringify(['road_admin', 'traffic_police', 'navigation_platform', 'vms_boards']),
    JSON.stringify(vmsMessages)
  );

  const vmsBoards = findNearbyVMSBoards(info.location.highwayId, info.location.direction, info.location.mileage);
  updateVMSBoards(vmsBoards, vmsMessages);

  pushMessage({
    type: 'control_plan',
    action: 'created',
    data: {
      id: planId,
      eventId,
      workOrderId,
      measures,
      effectiveFrom,
      effectiveTo,
      vmsMessages,
      navigationAlert: generateNavigationAlert(info, measures)
    },
    recipients: ['road_admin', 'traffic_police', 'operation_management']
  });

  console.log(`[管制方案] 已生成方案 ${planId}，包含 ${measures.length} 项管制措施，${vmsMessages.length} 条情报板消息`);
  return planId;
}

function buildControlMeasures(info: EventInfo): ControlMeasure[] {
  const measures: ControlMeasure[] = [];
  const { severity, eventType, location, trafficCondition } = info;
  const { mileage, direction, highwayName } = location;

  const affectRange = (rangeKm: number) => ({
    startMileage: Math.max(0, mileage - rangeKm),
    endMileage: mileage + rangeKm,
    direction: direction || '双向'
  });

  let speedLimit = 120;
  switch (severity) {
    case 'critical': speedLimit = 40; break;
    case 'high': speedLimit = 60; break;
    case 'medium': speedLimit = 80; break;
    case 'low': speedLimit = 100; break;
  }

  if (trafficCondition.congestionLevel >= 3) {
    speedLimit = Math.max(40, speedLimit - 20);
  }

  if (speedLimit < 120) {
    measures.push({
      type: 'speed_limit' as ControlType,
      details: {
        limitKmh: speedLimit,
        reason: `${getEventTypeName(eventType)}导致交通${severity === 'critical' ? '严重' : severity === 'high' ? '较大' : ''}影响`
      },
      affectedRange: affectRange(severity === 'critical' ? 5 : severity === 'high' ? 3 : 2)
    });
  }

  let laneRange = 0;
  let closedLanes: string[] = [];

  switch (eventType) {
    case 'traffic_accident':
      laneRange = severity === 'critical' ? 3 : 2;
      closedLanes = severity === 'critical' ? ['车道1', '车道2'] : ['车道1'];
      break;
    case 'vehicle_breakdown':
      laneRange = 1.5;
      closedLanes = [location.lane || '应急车道'];
      break;
    case 'abnormal_parking':
      laneRange = 1;
      closedLanes = [location.lane || '应急车道'];
      break;
    case 'road_damage':
      laneRange = severity === 'high' || severity === 'critical' ? 2 : 1;
      closedLanes = severity === 'critical' ? ['车道1'] : ['应急车道'];
      break;
    case 'weather_hazard':
      laneRange = 3;
      closedLanes = ['车道1', '车道2'];
      break;
    default:
      laneRange = 1;
      closedLanes = [];
  }

  if (closedLanes.length > 0) {
    measures.push({
      type: 'lane_closure' as ControlType,
      details: {
        closedLanes,
        openLanes: ['车道1', '车道2', '车道3', '车道4'].filter(l => !closedLanes.includes(l)),
        reason: `${getEventTypeName(eventType)}处置需要`
      },
      affectedRange: affectRange(laneRange)
    });
  }

  if (severity === 'critical') {
    measures.push({
      type: 'diversion' as ControlType,
      details: {
        diversionRoute: `${highwayName || '高速'}就近出口分流`,
        alternativeRoads: ['国省道替代路线', '地方道路']
      },
      affectedRange: affectRange(10)
    });
  }

  return measures;
}

function getEventTypeName(type: EventType): string {
  const names: Record<string, string> = {
    abnormal_parking: '异常停车',
    pedestrian_intrusion: '行人闯入',
    traffic_accident: '交通事故',
    vehicle_breakdown: '车辆故障',
    road_damage: '路面损坏',
    congestion: '交通拥堵',
    weather_hazard: '恶劣天气'
  };
  return names[type] || type;
}

function generateVMSMessages(info: EventInfo, measures: ControlMeasure[]): any[] {
  const messages: any[] = [];
  const { location, severity, eventType } = info;

  const prefix = severity === 'critical' ? '【紧急】' : severity === 'high' ? '【警告】' : '【提示】';
  const baseMsg = `${prefix}${location.highwayName || '高速'}${location.direction || ''}K${location.mileage.toFixed(1)}${getEventTypeName(eventType)}`;

  const speedMeasure = measures.find(m => m.type === 'speed_limit');
  const laneMeasure = measures.find(m => m.type === 'lane_closure');
  const diversionMeasure = measures.find(m => m.type === 'diversion');

  messages.push({
    boardPosition: 'upstream_3km',
    message: `${baseMsg}，请注意行车安全`,
    priority: severity === 'critical' ? 1 : severity === 'high' ? 2 : 3
  });

  if (speedMeasure) {
    const spd = (speedMeasure.details as any).limitKmh;
    messages.push({
      boardPosition: 'upstream_1km',
      message: `${baseMsg}，限速${spd}km/h`,
      priority: 2
    });
  }

  if (laneMeasure) {
    const lanes = (laneMeasure.details as any).closedLanes.join('、');
    messages.push({
      boardPosition: 'upstream_500m',
      message: `${baseMsg}，${lanes}关闭，请提前变道`,
      priority: 1
    });
  }

  if (diversionMeasure) {
    messages.push({
      boardPosition: 'upstream_5km',
      message: `${baseMsg}，建议从就近出口驶离`,
      priority: 1
    });
  }

  return messages;
}

function generateNavigationAlert(info: EventInfo, measures: ControlMeasure[]): any {
  const { location, severity, eventType, trafficCondition } = info;
  const speedMeasure = measures.find(m => m.type === 'speed_limit');
  const laneMeasure = measures.find(m => m.type === 'lane_closure');

  return {
    eventType,
    severity,
    location: {
      highway: location.highwayName,
      direction: location.direction,
      mileage: location.mileage
    },
    impact: {
      delayMinutes: Math.round(trafficCondition.congestionLevel * 5),
      congestionLevel: trafficCondition.congestionLevel,
      currentSpeed: trafficCondition.speed
    },
    restrictions: {
      speedLimit: speedMeasure ? (speedMeasure.details as any).limitKmh : null,
      closedLanes: laneMeasure ? (laneMeasure.details as any).closedLanes : []
    },
    description: `${location.highwayName || '高速'}${location.direction || ''}K${location.mileage.toFixed(1)}发生${getEventTypeName(eventType)}`
  };
}

function findNearbyVMSBoards(highwayId: string, direction: string, mileage: number): any[] {
  const db = getDatabase();
  const range = 10;

  const rows = db.prepare(`
    SELECT * FROM vms_boards
    WHERE highway_id = ? AND status = 'online'
      AND (direction = ? OR direction = '双向' OR ? = '双向')
      AND ABS(mileage - ?) <= ?
    ORDER BY ABS(mileage - ?) ASC
    LIMIT 6
  `).all(highwayId, direction, direction, mileage, range, mileage) as any[];

  return rows;
}

function updateVMSBoards(boards: any[], messages: any[]): void {
  const db = getDatabase();
  const now = getCurrentTimeISO();

  const msgByPosition: Record<string, string> = {};
  for (const m of messages) {
    msgByPosition[m.boardPosition] = m.message;
  }

  const positions = ['upstream_5km', 'upstream_3km', 'upstream_1km', 'upstream_500m'];
  const msgPriority = Object.values(msgByPosition);

  boards.forEach((board, idx) => {
    const msg = msgPriority[idx % msgPriority.length] || msgPriority[0] || '注意行车安全';
    db.prepare(`
      UPDATE vms_boards
      SET current_message = ?, last_updated = ?
      WHERE id = ?
    `).run(msg, now, board.id);
  });
}

export function getControlPlanByWorkOrderId(workOrderId: string): any {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM control_plans WHERE work_order_id = ?').get(workOrderId) as any;
  if (!row) return null;

  return {
    ...row,
    measures: parseJSONSafe(row.measures, []),
    vmsMessages: parseJSONSafe(row.vms_messages, []),
    publishedTo: parseJSONSafe(row.published_to, [])
  };
}

export function getControlPlanById(id: string): any {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM control_plans WHERE id = ?').get(id) as any;
  if (!row) return null;

  return {
    ...row,
    measures: parseJSONSafe(row.measures, []),
    vmsMessages: parseJSONSafe(row.vms_messages, []),
    publishedTo: parseJSONSafe(row.published_to, [])
  };
}

export function cancelControlPlan(id: string): boolean {
  const db = getDatabase();
  const now = getCurrentTimeISO();
  const result = db.prepare(`
    UPDATE control_plans SET status = 'cancelled', effective_to = ? WHERE id = ? AND status = 'active'
  `).run(now, id);

  if (result.changes > 0) {
    pushMessage({
      type: 'control_plan',
      action: 'cancelled',
      data: { id },
      recipients: ['road_admin', 'traffic_police', 'operation_management']
    });
    return true;
  }
  return false;
}

export function listControlPlans(params: {
  highwayId?: string;
  status?: string;
  eventType?: EventType;
  startDate?: string;
  endDate?: string;
} = {}): any[] {
  const db = getDatabase();
  const conditions: string[] = [];
  const values: any[] = [];

  if (params.status) {
    conditions.push('cp.status = ?');
    values.push(params.status);
  }
  if (params.startDate) {
    conditions.push('cp.generated_at >= ?');
    values.push(params.startDate + 'T00:00:00.000Z');
  }
  if (params.endDate) {
    conditions.push('cp.generated_at <= ?');
    values.push(params.endDate + 'T23:59:59.999Z');
  }

  const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';

  const rows = db.prepare(`
    SELECT cp.*, de.event_type, de.highway_id
    FROM control_plans cp
    LEFT JOIN detected_events de ON cp.event_id = de.id
    ${whereClause}
    ORDER BY cp.generated_at DESC
    LIMIT 100
  `).all(...values) as any[];

  return rows.map(row => ({
    ...row,
    measures: parseJSONSafe(row.measures, []),
    vmsMessages: parseJSONSafe(row.vms_messages, []),
    publishedTo: parseJSONSafe(row.published_to, [])
  }));
}
