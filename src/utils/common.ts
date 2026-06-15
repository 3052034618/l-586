import { v4 as uuidv4 } from 'uuid';
import type { EventType, SeverityLevel, RescueResourceType } from '../types';

export function generateId(prefix: string = ''): string {
  return prefix ? `${prefix}${uuidv4().replace(/-/g, '').substr(0, 12).toUpperCase()}` : uuidv4();
}

export function getCurrentTimeISO(): string {
  return new Date().toISOString();
}

export function formatDate(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

export function formatDateOnly(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  return d.toISOString().slice(0, 10);
}

export function getDateDaysAgo(days: number): Date {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d;
}

export function getStartOfDay(date: Date = new Date()): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function getEndOfDay(date: Date = new Date()): Date {
  const d = new Date(date);
  d.setHours(23, 59, 59, 999);
  return d;
}

export function calculateDistance(
  lat1: number, lon1: number,
  lat2: number, lon2: number
): number {
  const R = 6371;
  const dLat = deg2rad(lat2 - lat1);
  const dLon = deg2rad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(deg2rad(lat1)) * Math.cos(deg2rad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function calculateMileageDistance(
  m1: number, m2: number, highwayLength?: number
): number {
  return Math.abs(m1 - m2);
}

function deg2rad(deg: number): number {
  return deg * (Math.PI / 180);
}

export function getRequiredRescueTypes(eventType: EventType, severity: SeverityLevel): RescueResourceType[] {
  const types: RescueResourceType[] = ['patrol_car'];

  switch (eventType) {
    case 'abnormal_parking':
      types.push('tow_truck');
      if (severity === 'high' || severity === 'critical') {
        types.push('ambulance');
      }
      break;
    case 'pedestrian_intrusion':
      if (severity === 'high' || severity === 'critical') {
        types.push('ambulance');
      }
      break;
    case 'traffic_accident':
      types.push('tow_truck');
      types.push('ambulance');
      if (severity === 'critical') {
        types.push('fire_truck');
      }
      break;
    case 'vehicle_breakdown':
      types.push('tow_truck');
      break;
    case 'road_damage':
      if (severity === 'high' || severity === 'critical') {
        types.push('fire_truck');
      }
      break;
    case 'weather_hazard':
      if (severity === 'high' || severity === 'critical') {
        types.push('fire_truck');
      }
      break;
    case 'congestion':
      break;
  }

  return Array.from(new Set(types));
}

export function calculatePriority(severity: SeverityLevel, congestionLevel: number): number {
  let priority = 0;

  switch (severity) {
    case 'critical': priority = 100; break;
    case 'high': priority = 75; break;
    case 'medium': priority = 50; break;
    case 'low': priority = 25; break;
  }

  priority += congestionLevel * 5;

  return Math.min(100, priority);
}

export function getSeverityWeight(severity: SeverityLevel): number {
  switch (severity) {
    case 'critical': return 4;
    case 'high': return 3;
    case 'medium': return 2;
    case 'low': return 1;
    default: return 1;
  }
}

export function parseJSONSafe<T>(str: string | null | undefined, defaultValue: T): T {
  if (!str) return defaultValue;
  try {
    return JSON.parse(str) as T;
  } catch {
    return defaultValue;
  }
}

export function minutesBetween(date1: Date | string, date2: Date | string): number {
  const d1 = typeof date1 === 'string' ? new Date(date1) : date1;
  const d2 = typeof date2 === 'string' ? new Date(date2) : date2;
  return Math.abs((d2.getTime() - d1.getTime()) / 60000);
}

export function hoursBetween(date1: Date | string, date2: Date | string): number {
  return minutesBetween(date1, date2) / 60;
}

export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60000);
}
