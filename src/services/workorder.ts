import { getDatabase } from '../database';
import type { WorkOrder, AssignedUnit, EventType, SeverityLevel, RescueResourceType, Location, TrafficCondition, WorkOrderStatus } from '../types';
import { generateId, getCurrentTimeISO, calculateDistance, getRequiredRescueTypes, calculatePriority, addMinutes, parseJSONSafe } from '../utils/common';
import { pushMessage } from './websocket';
import { generateControlPlan } from './controlPlan';
import { checkDuplicateEventRisk } from './event';

interface EventInfo {
  eventType: EventType;
  severity: SeverityLevel;
  location: Location;
  description: string;
  trafficCondition: TrafficCondition;
  detectedAt: string;
}

export function createWorkOrderForEvent(eventId: string, info: EventInfo): { workOrderId: string; assignedUnits: AssignedUnit[] } {
  const db = getDatabase();

  const requiredTypes = getRequiredRescueTypes(info.eventType, info.severity);
  const priority = calculatePriority(info.severity, info.trafficCondition.congestionLevel);
  const workOrderId = generateId('WO');
  const createdAt = getCurrentTimeISO();

  const assignedUnits = assignRescueUnits(
    info.location.highwayId,
    info.location.mileage,
    info.location.latitude,
    info.location.longitude,
    requiredTypes
  );

  const estimatedArrival = assignedUnits.length > 0
    ? addMinutes(new Date(), Math.max(...assignedUnits.map(u => u.eta))).toISOString()
    : null;

  const insertWO = db.prepare(`
    INSERT INTO work_orders (
      id, event_id, event_type, severity, highway_id, highway_name, direction,
      mileage, latitude, longitude, lane, description, status, priority,
      estimated_arrival, created_at, assigned_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertWO.run(
    workOrderId,
    eventId,
    info.eventType,
    info.severity,
    info.location.highwayId,
    info.location.highwayName,
    info.location.direction,
    info.location.mileage,
    info.location.latitude,
    info.location.longitude,
    info.location.lane,
    info.description,
    assignedUnits.length > 0 ? 'assigned' : 'pending',
    priority,
    estimatedArrival,
    createdAt,
    assignedUnits.length > 0 ? createdAt : null
  );

  const insertAssigned = db.prepare(`
    INSERT INTO assigned_units (
      work_order_id, unit_id, unit_name, resource_type, distance_km,
      eta_minutes, vehicle_id, driver_name, driver_phone, assigned_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const tx = db.transaction(() => {
    for (const unit of assignedUnits) {
      insertAssigned.run(
        workOrderId,
        unit.unitId,
        unit.unitName,
        unit.resourceType,
        unit.distanceKm,
        unit.eta,
        unit.vehicleId || null,
        unit.driverName || null,
        unit.driverPhone || null,
        createdAt
      );
    }
  });
  tx();

  if (assignedUnits.length > 0) {
    const recipientUnits = assignedUnits.map(u => `unit:${u.unitId}`);
    pushMessage({
      type: 'work_order',
      action: 'assigned',
      data: {
        id: workOrderId,
        eventId,
        eventType: info.eventType,
        severity: info.severity,
        location: info.location,
        description: info.description,
        priority,
        estimatedArrival,
        assignedUnits: assignedUnits.map(u => ({
          unitId: u.unitId,
          unitName: u.unitName,
          resourceType: u.resourceType,
          eta: u.eta
        }))
      },
      recipients: ['road_admin', 'traffic_police', 'operation_management', ...recipientUnits]
    });
  }

  generateControlPlan(eventId, workOrderId, info);

  checkAndMarkRiskHazard(eventId, info);

  return { workOrderId, assignedUnits };
}

function assignRescueUnits(
  highwayId: string,
  mileage: number,
  latitude: number,
  longitude: number,
  requiredTypes: RescueResourceType[]
): AssignedUnit[] {
  const db = getDatabase();
  const assignedUnits: AssignedUnit[] = [];

  for (const resourceType of requiredTypes) {
    const units = db.prepare(`
      SELECT * FROM rescue_units
      WHERE type = ? AND available_vehicles > 0
      ORDER BY (ABS(base_mileage - ?)) ASC
      LIMIT 5
    `).all(resourceType, mileage) as any[];

    const rankedUnits = units.map(u => {
      const useGeo = latitude && longitude && u.latitude && u.longitude;
      let distance: number;
      if (useGeo) {
        distance = calculateDistance(latitude, longitude, u.latitude, u.longitude);
      } else {
        distance = Math.abs(u.base_mileage - mileage);
      }
      const avgSpeedKmh = 60;
      const travelTimeMin = (distance / avgSpeedKmh) * 60;
      const eta = Math.ceil(travelTimeMin + u.avg_response_time);
      const score = eta + distance * 0.5;

      return { ...u, distance, eta, score };
    }).sort((a, b) => a.score - b.score);

    if (rankedUnits.length > 0) {
      const best = rankedUnits[0];
      assignedUnits.push({
        unitId: best.id,
        unitName: best.name,
        resourceType: resourceType,
        distanceKm: parseFloat(best.distance.toFixed(2)),
        eta: best.eta
      });
    }
  }

  return assignedUnits;
}

function checkAndMarkRiskHazard(eventId: string, info: EventInfo): void {
  const risk = checkDuplicateEventRisk(
    info.location.highwayId,
    info.location.direction,
    info.location.mileage,
    info.eventType
  );

  if (risk.isHighRisk || risk.count >= 2) {
    const db = getDatabase();

    const existing = db.prepare(`
      SELECT * FROM risk_hazards
      WHERE highway_id = ? AND direction = ? AND event_type = ?
        AND ABS(mileage - ?) <= 2 AND status != 'resolved'
    `).get(
      info.location.highwayId,
      info.location.direction,
      info.eventType,
      info.location.mileage
    ) as any;

    const now = getCurrentTimeISO();

    if (existing) {
      db.prepare(`
        UPDATE risk_hazards
        SET occurrence_count = occurrence_count + 1,
            last_occurrence = ?,
            risk_level = ?,
            notified_at = ?
        WHERE id = ?
      `).run(
        info.detectedAt,
        risk.count >= 3 ? 'high' : 'medium',
        now,
        existing.id
      );

      pushMessage({
        type: 'hazard',
        action: 'updated',
        data: {
          id: existing.id,
          eventType: info.eventType,
          location: info.location,
          occurrenceCount: (existing.occurrence_count || 0) + 1,
          riskLevel: risk.count >= 3 ? 'high' : 'medium'
        },
        recipients: ['operation_management', 'road_admin']
      });
    } else {
      const hazardId = generateId('HZD');
      db.prepare(`
        INSERT INTO risk_hazards (
          id, highway_id, highway_name, direction, mileage, latitude, longitude,
          event_type, occurrence_count, first_occurrence, last_occurrence,
          risk_level, notified_departments, notified_at, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        hazardId,
        info.location.highwayId,
        info.location.highwayName,
        info.location.direction,
        info.location.mileage,
        info.location.latitude,
        info.location.longitude,
        info.eventType,
        risk.count,
        info.detectedAt,
        info.detectedAt,
        risk.count >= 3 ? 'high' : 'medium',
        JSON.stringify(['养护部门', '路政部门']),
        now,
        'open'
      );

      pushMessage({
        type: 'hazard',
        action: 'created',
        data: {
          id: hazardId,
          eventType: info.eventType,
          location: info.location,
          occurrenceCount: risk.count,
          riskLevel: risk.count >= 3 ? 'high' : 'medium',
          thresholdDays: risk.thresholdDays,
          message: `同一路段${risk.thresholdDays}天内已出现${risk.count}次同类事件，标记为${risk.count >= 3 ? '高' : '中'}风险隐患，已通知养护部门`
        },
        recipients: ['operation_management', 'road_admin']
      });
    }
  }
}

export function getWorkOrderById(id: string): any {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(id) as any;
  if (!row) return null;

  const assignedRows = db.prepare(`
    SELECT * FROM assigned_units WHERE work_order_id = ?
  `).all(id) as any[];

  return {
    ...row,
    location: {
      highwayId: row.highway_id,
      highwayName: row.highway_name,
      direction: row.direction,
      mileage: row.mileage,
      latitude: row.latitude,
      longitude: row.longitude,
      lane: row.lane
    },
    assignedUnits: assignedRows.map(ar => ({
      unitId: ar.unit_id,
      unitName: ar.unit_name,
      resourceType: ar.resource_type,
      distanceKm: ar.distance_km,
      eta: ar.eta_minutes,
      vehicleId: ar.vehicle_id,
      driverName: ar.driver_name,
      driverPhone: ar.driver_phone,
      assignedAt: ar.assigned_at
    }))
  };
}

export function updateWorkOrderStatus(id: string, status: WorkOrderStatus, extra: any = {}): boolean {
  const db = getDatabase();
  const now = getCurrentTimeISO();

  const updates: string[] = ['status = ?'];
  const values: any[] = [status];

  switch (status) {
    case 'assigned':
      updates.push('assigned_at = ?');
      values.push(now);
      break;
    case 'dispatched':
      updates.push('dispatched_at = ?');
      values.push(now);
      break;
    case 'arrived':
      updates.push('arrived_at = ?');
      values.push(now);
      break;
    case 'completed':
      updates.push('completed_at = ?');
      values.push(now);
      break;
    case 'cancelled':
      if (extra.cancellationReason) {
        updates.push('cancellation_reason = ?');
        values.push(extra.cancellationReason);
      }
      break;
  }

  values.push(id);

  const result = db.prepare(`UPDATE work_orders SET ${updates.join(', ')} WHERE id = ?`).run(...values);

  if (result.changes > 0) {
    pushMessage({
      type: 'work_order',
      action: status === 'completed' ? 'completed' : status === 'cancelled' ? 'cancelled' : 'updated',
      data: {
        id,
        status,
        ...extra
      },
      recipients: ['road_admin', 'traffic_police', 'operation_management']
    });
    return true;
  }
  return false;
}

export function listWorkOrders(params: {
  highwayId?: string;
  eventType?: EventType;
  status?: WorkOrderStatus;
  startDate?: string;
  endDate?: string;
  page?: number;
  pageSize?: number;
} = {}): { list: any[]; total: number } {
  const db = getDatabase();
  const conditions: string[] = [];
  const values: any[] = [];

  if (params.highwayId) {
    conditions.push('highway_id = ?');
    values.push(params.highwayId);
  }
  if (params.eventType) {
    conditions.push('event_type = ?');
    values.push(params.eventType);
  }
  if (params.status) {
    conditions.push('status = ?');
    values.push(params.status);
  }
  if (params.startDate) {
    conditions.push('created_at >= ?');
    values.push(params.startDate + 'T00:00:00.000Z');
  }
  if (params.endDate) {
    conditions.push('created_at <= ?');
    values.push(params.endDate + 'T23:59:59.999Z');
  }

  const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';
  const countRow = db.prepare(`SELECT COUNT(*) as cnt FROM work_orders ${whereClause}`).get(...values) as { cnt: number };

  const page = params.page || 1;
  const pageSize = params.pageSize || 20;
  const offset = (page - 1) * pageSize;

  const rows = db.prepare(`
    SELECT * FROM work_orders ${whereClause}
    ORDER BY priority DESC, created_at DESC
    LIMIT ? OFFSET ?
  `).all(...values, pageSize, offset) as any[];

  const list = rows.map(row => ({
    ...row,
    location: {
      highwayId: row.highway_id,
      highwayName: row.highway_name,
      direction: row.direction,
      mileage: row.mileage,
      latitude: row.latitude,
      longitude: row.longitude,
      lane: row.lane
    }
  }));

  return { list, total: countRow.cnt };
}
