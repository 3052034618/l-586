import { getDatabase } from '../database';
import type { Bill, BillItem, BillStatus, RescueResourceType, SettlementRecord } from '../types';
import { generateId, getCurrentTimeISO, parseJSONSafe, hoursBetween, formatDateOnly } from '../utils/common';
import { pushMessage } from './websocket';

interface BillingContext {
  arrivedAt: string;
  completedAt: string;
  travelDistanceKm: number;
  towedVehicles: string[];
  personnelCount: number;
}

interface AssignedUnitInfo {
  unitId: string;
  unitName: string;
  resourceType: RescueResourceType;
  distanceKm: number;
}

const RESOURCE_RATES: Record<string, {
  baseFee: number;
  perKmRate: number;
  perHourRate: number;
  personnelRate: number;
  towRate: number;
}> = {
  tow_truck: { baseFee: 300, perKmRate: 15, perHourRate: 120, personnelRate: 0, towRate: 500 },
  ambulance: { baseFee: 500, perKmRate: 20, perHourRate: 200, personnelRate: 50, towRate: 0 },
  fire_truck: { baseFee: 800, perKmRate: 30, perHourRate: 300, personnelRate: 80, towRate: 0 },
  patrol_car: { baseFee: 100, perKmRate: 8, perHourRate: 60, personnelRate: 30, towRate: 0 }
};

export function generateBill(
  workOrderId: string,
  eventId: string,
  assignedUnit: AssignedUnitInfo,
  context: BillingContext
): string {
  const db = getDatabase();
  const rate = RESOURCE_RATES[assignedUnit.resourceType] || RESOURCE_RATES.patrol_car;
  const now = getCurrentTimeISO();

  const rescueDuration = hoursBetween(context.arrivedAt, context.completedAt);
  const travelDistance = context.travelDistanceKm || assignedUnit.distanceKm * 2;

  const items: BillItem[] = [];

  items.push({
    code: 'BASE',
    name: `${getResourceTypeName(assignedUnit.resourceType)}出动基础费`,
    quantity: 1,
    unit: '次',
    unitPrice: rate.baseFee,
    amount: rate.baseFee,
    remark: '包含车辆出动、人员集结等基础成本'
  });

  if (travelDistance > 0) {
    items.push({
      code: 'TRAVEL',
      name: '行驶里程费',
      quantity: parseFloat(travelDistance.toFixed(2)),
      unit: '公里',
      unitPrice: rate.perKmRate,
      amount: parseFloat((travelDistance * rate.perKmRate).toFixed(2)),
      remark: `往返里程 ${travelDistance.toFixed(2)} 公里`
    });
  }

  if (rescueDuration > 0) {
    items.push({
      code: 'TIME',
      name: '救援时长费',
      quantity: parseFloat(rescueDuration.toFixed(2)),
      unit: '小时',
      unitPrice: rate.perHourRate,
      amount: parseFloat((rescueDuration * rate.perHourRate).toFixed(2)),
      remark: `救援时长 ${rescueDuration.toFixed(2)} 小时`
    });
  }

  if (rate.personnelRate > 0 && context.personnelCount > 0) {
    items.push({
      code: 'PERSONNEL',
      name: '人员作业费',
      quantity: context.personnelCount,
      unit: '人次',
      unitPrice: rate.personnelRate,
      amount: context.personnelCount * rate.personnelRate,
      remark: `救援人员 ${context.personnelCount} 人次`
    });
  }

  if (rate.towRate > 0 && context.towedVehicles && context.towedVehicles.length > 0) {
    items.push({
      code: 'TOW',
      name: '车辆拖曳费',
      quantity: context.towedVehicles.length,
      unit: '辆',
      unitPrice: rate.towRate,
      amount: context.towedVehicles.length * rate.towRate,
      remark: `拖曳车辆: ${context.towedVehicles.join('、')}`
    });
  }

  const totalAmount = items.reduce((sum, item) => sum + item.amount, 0);

  const billId = generateId('BL');

  db.prepare(`
    INSERT INTO bills (
      id, work_order_id, event_id, unit_id, unit_name, items, total_amount,
      travel_distance_km, rescue_duration_hours, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    billId,
    workOrderId,
    eventId,
    assignedUnit.unitId,
    assignedUnit.unitName,
    JSON.stringify(items),
    parseFloat(totalAmount.toFixed(2)),
    parseFloat(travelDistance.toFixed(2)),
    parseFloat(rescueDuration.toFixed(2)),
    'unpaid',
    now
  );

  pushMessage({
    type: 'bill',
    action: 'created',
    data: {
      id: billId,
      workOrderId,
      eventId,
      unitId: assignedUnit.unitId,
      unitName: assignedUnit.unitName,
      resourceType: assignedUnit.resourceType,
      totalAmount: parseFloat(totalAmount.toFixed(2)),
      items,
      status: 'unpaid'
    },
    recipients: ['operation_management', `unit:${assignedUnit.unitId}`]
  });

  console.log(`[账单] 账单 ${billId} 已生成，金额 ¥${totalAmount.toFixed(2)}`);
  return billId;
}

function getResourceTypeName(type: RescueResourceType): string {
  const names: Record<string, string> = {
    tow_truck: '拖车',
    ambulance: '救护车',
    fire_truck: '消防车',
    patrol_car: '路政巡逻车'
  };
  return names[type] || type;
}

export function getBillById(id: string): any {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM bills WHERE id = ?').get(id) as any;
  if (!row) return null;

  return {
    ...row,
    items: parseJSONSafe(row.items, [])
  };
}

export function getBillsByWorkOrderId(workOrderId: string): any[] {
  const db = getDatabase();
  const rows = db.prepare('SELECT * FROM bills WHERE work_order_id = ? ORDER BY created_at').all(workOrderId) as any[];
  return rows.map(row => ({
    ...row,
    items: parseJSONSafe(row.items, [])
  }));
}

export function updateBillStatus(id: string, status: BillStatus): boolean {
  const db = getDatabase();
  const updates: string[] = ['status = ?'];
  const values: any[] = [status];

  if (status === 'paid') {
    updates.push('paid_at = ?');
    values.push(getCurrentTimeISO());
  }

  values.push(id);

  const result = db.prepare(`UPDATE bills SET ${updates.join(', ')} WHERE id = ?`).run(...values);

  if (result.changes > 0) {
    pushMessage({
      type: 'bill',
      action: 'updated',
      data: { id, status },
      recipients: ['operation_management']
    });
    return true;
  }
  return false;
}

export function listBills(params: {
  highwayId?: string;
  unitId?: string;
  status?: BillStatus;
  startDate?: string;
  endDate?: string;
  settlementPeriod?: string;
  page?: number;
  pageSize?: number;
} = {}): { list: any[]; total: number; summary: { count: number; totalAmount: number; paidAmount: number; unpaidAmount: number } } {
  const db = getDatabase();
  const conditions: string[] = [];
  const values: any[] = [];

  if (params.highwayId) {
    conditions.push(`wo.highway_id = ?`);
    values.push(params.highwayId);
  }
  if (params.unitId) {
    conditions.push('b.unit_id = ?');
    values.push(params.unitId);
  }
  if (params.status) {
    conditions.push('b.status = ?');
    values.push(params.status);
  }
  if (params.settlementPeriod) {
    conditions.push('b.settlement_period = ?');
    values.push(params.settlementPeriod);
  }
  if (params.startDate) {
    conditions.push('b.created_at >= ?');
    values.push(params.startDate + 'T00:00:00.000Z');
  }
  if (params.endDate) {
    conditions.push('b.created_at <= ?');
    values.push(params.endDate + 'T23:59:59.999Z');
  }

  const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';

  const summaryRow = db.prepare(`
    SELECT
      COUNT(*) as count,
      COALESCE(SUM(b.total_amount), 0) as total_amount,
      COALESCE(SUM(CASE WHEN b.status = 'paid' THEN b.total_amount ELSE 0 END), 0) as paid_amount,
      COALESCE(SUM(CASE WHEN b.status != 'paid' THEN b.total_amount ELSE 0 END), 0) as unpaid_amount
    FROM bills b
    LEFT JOIN work_orders wo ON b.work_order_id = wo.id
    ${whereClause}
  `).get(...values) as any;

  const countRow = db.prepare(`
    SELECT COUNT(*) as cnt
    FROM bills b
    LEFT JOIN work_orders wo ON b.work_order_id = wo.id
    ${whereClause}
  `).get(...values) as { cnt: number };

  const page = params.page || 1;
  const pageSize = params.pageSize || 50;
  const offset = (page - 1) * pageSize;

  const rows = db.prepare(`
    SELECT b.*, wo.highway_id, wo.highway_name
    FROM bills b
    LEFT JOIN work_orders wo ON b.work_order_id = wo.id
    ${whereClause}
    ORDER BY b.created_at DESC
    LIMIT ? OFFSET ?
  `).all(...values, pageSize, offset) as any[];

  const list = rows.map(row => ({
    ...row,
    items: parseJSONSafe(row.items, [])
  }));

  return {
    list,
    total: countRow.cnt,
    summary: {
      count: summaryRow.count,
      totalAmount: parseFloat(summaryRow.total_amount),
      paidAmount: parseFloat(summaryRow.paid_amount),
      unpaidAmount: parseFloat(summaryRow.unpaid_amount)
    }
  };
}

export function createSettlement(params: {
  period: string;
  highwayId?: string;
}): string {
  const db = getDatabase();
  const { period, highwayId } = params;

  const billsResult = listBills({
    settlementPeriod: period,
    highwayId,
    pageSize: 1000
  });

  let billList = billsResult.list;

  if (billList.length === 0) {
    const unpaid = listBills({
      status: 'unpaid',
      highwayId,
      pageSize: 1000
    });

    billList = unpaid.list;

    const updateStmt = db.prepare(`UPDATE bills SET settlement_period = ? WHERE id = ?`);
    const tx = db.transaction(() => {
      for (const b of billList) {
        updateStmt.run(period, b.id);
      }
    });
    tx();

    billList = listBills({
      settlementPeriod: period,
      highwayId,
      pageSize: 1000
    }).list;
  }

  const summary = billList.reduce((acc, b) => {
    acc.totalAmount += b.total_amount || 0;
    if (b.status === 'paid') acc.paidAmount += b.total_amount || 0;
    else acc.unpaidAmount += b.total_amount || 0;
    return acc;
  }, { totalAmount: 0, paidAmount: 0, unpaidAmount: 0 });

  const itemsByUnit: Record<string, { unitId: string; unitName: string; amount: number; billIds: string[]; status: BillStatus }> = {};

  for (const b of billList) {
    const key = b.unit_id;
    if (!itemsByUnit[key]) {
      itemsByUnit[key] = {
        unitId: b.unit_id,
        unitName: b.unit_name,
        amount: 0,
        billIds: [],
        status: 'unpaid' as BillStatus
      };
    }
    itemsByUnit[key].amount += b.total_amount || 0;
    itemsByUnit[key].billIds.push(b.id);
  }

  const items = Object.values(itemsByUnit).map(u => ({
    unitId: u.unitId,
    unitName: u.unitName,
    amount: parseFloat(u.amount.toFixed(2)),
    billCount: u.billIds.length,
    billIds: u.billIds,
    status: u.status
  }));

  const settlementId = generateId('STL');
  const now = getCurrentTimeISO();

  db.prepare(`
    INSERT INTO settlement_records (
      id, period, highway_id, bill_count, total_amount, paid_amount, unpaid_amount, status, items, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    settlementId,
    period,
    highwayId || null,
    billList.length,
    parseFloat(summary.totalAmount.toFixed(2)),
    parseFloat(summary.paidAmount.toFixed(2)),
    parseFloat(summary.unpaidAmount.toFixed(2)),
    billList.length === 0 ? 'completed' : 'in_progress',
    JSON.stringify(items),
    now
  );

  pushMessage({
    type: 'bill',
    action: 'settlement_created',
    data: {
      id: settlementId,
      period,
      highwayId,
      billCount: billList.length,
      totalAmount: parseFloat(summary.totalAmount.toFixed(2)),
      paidAmount: parseFloat(summary.paidAmount.toFixed(2)),
      unpaidAmount: parseFloat(summary.unpaidAmount.toFixed(2)),
      unitCount: items.length
    },
    recipients: ['operation_management']
  });

  console.log(`[对账] 结算单 ${settlementId} (${period}) 已生成，账单 ${billList.length} 笔，总金额 ¥${summary.totalAmount.toFixed(2)}`);
  return settlementId;
}

export function getSettlementById(id: string): any {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM settlement_records WHERE id = ?').get(id) as any;
  if (!row) return null;
  return {
    ...row,
    items: parseJSONSafe(row.items, [])
  };
}

export function listSettlements(params: {
  period?: string;
  highwayId?: string;
  status?: string;
} = {}): any[] {
  const db = getDatabase();
  const conditions: string[] = [];
  const values: any[] = [];

  if (params.period) {
    conditions.push('period = ?');
    values.push(params.period);
  }
  if (params.highwayId) {
    conditions.push('highway_id = ?');
    values.push(params.highwayId);
  }
  if (params.status) {
    conditions.push('status = ?');
    values.push(params.status);
  }

  const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';

  const rows = db.prepare(`
    SELECT * FROM settlement_records ${whereClause}
    ORDER BY period DESC
    LIMIT 100
  `).all(...values) as any[];

  return rows.map(row => ({
    ...row,
    items: parseJSONSafe(row.items, [])
  }));
}
