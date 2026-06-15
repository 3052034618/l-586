import { getDatabase } from '../database';
import type { EventDetectData, EventType, SeverityLevel } from '../types';
import { generateId, getCurrentTimeISO, parseJSONSafe } from '../utils/common';
import { pushMessage } from './websocket';
import { createWorkOrderForEvent } from './workorder';

export function submitEventDetection(data: any): { eventId: string; workOrderId: string } {
  const db = getDatabase();

  const eventId = data.id || generateId('EVT');
  const eventType: EventType = data.eventType;
  const severity: SeverityLevel = data.severity;
  const location = data.location || {};
  const trafficCondition = data.trafficCondition || {};
  const detectedAt = data.detectedAt ? new Date(data.detectedAt).toISOString() : getCurrentTimeISO();

  const insertEvent = db.prepare(`
    INSERT INTO detected_events (
      id, event_type, severity, highway_id, highway_name, direction, mileage,
      latitude, longitude, lane, description, detected_at, source, reported_by,
      images, traffic_flow, traffic_speed, traffic_occupancy, congestion_level
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertEvent.run(
    eventId,
    eventType,
    severity,
    location.highwayId,
    location.highwayName,
    location.direction,
    location.mileage,
    location.latitude,
    location.longitude,
    location.lane,
    data.description,
    detectedAt,
    data.source || 'operation_center',
    data.reportedBy || null,
    data.images ? JSON.stringify(data.images) : null,
    trafficCondition.flow || null,
    trafficCondition.speed || null,
    trafficCondition.occupancy || null,
    trafficCondition.congestionLevel || 0
  );

  pushMessage({
    type: 'event',
    action: 'created',
    data: {
      id: eventId,
      eventType,
      severity,
      location,
      description: data.description,
      detectedAt
    },
    recipients: ['road_admin', 'traffic_police', 'operation_management']
  });

  const workOrderResult = createWorkOrderForEvent(eventId, {
    eventType,
    severity,
    location,
    description: data.description,
    trafficCondition,
    detectedAt
  });

  return { eventId, workOrderId: workOrderResult.workOrderId };
}

export function getEventById(id: string): any {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM detected_events WHERE id = ?').get(id) as any;
  if (!row) return null;

  return {
    ...row,
    images: parseJSONSafe<string[]>(row.images, []),
    location: {
      highwayId: row.highway_id,
      highwayName: row.highway_name,
      direction: row.direction,
      mileage: row.mileage,
      latitude: row.latitude,
      longitude: row.longitude,
      lane: row.lane
    },
    trafficCondition: {
      flow: row.traffic_flow,
      speed: row.traffic_speed,
      occupancy: row.traffic_occupancy,
      congestionLevel: row.congestion_level
    }
  };
}

export function listEvents(params: {
  highwayId?: string;
  eventType?: EventType;
  severity?: SeverityLevel;
  status?: string;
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
  if (params.severity) {
    conditions.push('severity = ?');
    values.push(params.severity);
  }
  if (params.status) {
    conditions.push('status = ?');
    values.push(params.status);
  }
  if (params.startDate) {
    conditions.push('detected_at >= ?');
    values.push(params.startDate + 'T00:00:00.000Z');
  }
  if (params.endDate) {
    conditions.push('detected_at <= ?');
    values.push(params.endDate + 'T23:59:59.999Z');
  }

  const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';

  const countRow = db.prepare(`SELECT COUNT(*) as cnt FROM detected_events ${whereClause}`).get(...values) as { cnt: number };

  const page = params.page || 1;
  const pageSize = params.pageSize || 20;
  const offset = (page - 1) * pageSize;

  const rows = db.prepare(`
    SELECT * FROM detected_events ${whereClause}
    ORDER BY detected_at DESC
    LIMIT ? OFFSET ?
  `).all(...values, pageSize, offset) as any[];

  const list = rows.map(row => ({
    ...row,
    images: parseJSONSafe<string[]>(row.images, []),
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

export function checkDuplicateEventRisk(highwayId: string, direction: string, mileage: number, eventType: EventType): { isHighRisk: boolean; count: number; thresholdDays: number } {
  const db = getDatabase();
  const thresholdDays = 30;
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - thresholdDays);

  const toleranceKm = 2;
  const minMileage = mileage - toleranceKm;
  const maxMileage = mileage + toleranceKm;

  const row = db.prepare(`
    SELECT COUNT(*) as cnt FROM detected_events
    WHERE highway_id = ?
      AND direction = ?
      AND mileage >= ? AND mileage <= ?
      AND event_type = ?
      AND detected_at >= ?
      AND status = 'open' OR status = 'resolved'
  `).get(highwayId, direction, minMileage, maxMileage, eventType, startDate.toISOString()) as { cnt: number };

  const thresholdCount = 3;

  return {
    isHighRisk: row.cnt >= thresholdCount,
    count: row.cnt,
    thresholdDays
  };
}
