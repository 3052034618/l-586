import { Router, Request, Response } from 'express';
import {
  submitEventDetection,
  getEventById,
  listEvents
} from '../services/event';
import {
  getWorkOrderById,
  updateWorkOrderStatus,
  listWorkOrders
} from '../services/workorder';
import {
  submitDisposalResult,
  getReviewByEventId,
  getDisposalByWorkOrderId,
  listRiskHazards,
  resolveRiskHazard
} from '../services/disposal';
import {
  getControlPlanById,
  getControlPlanByWorkOrderId,
  listControlPlans,
  cancelControlPlan
} from '../services/controlPlan';
import {
  getBillById,
  getBillsByWorkOrderId,
  updateBillStatus,
  listBills,
  createSettlement,
  getSettlementById,
  listSettlements
} from '../services/billing';
import {
  generateDailyReport,
  getReportById,
  getReportByDate,
  listReports,
  exportReportCSV,
  exportReportJSON,
  listRescueUnits,
  listHighways,
  listVMSBoards
} from '../services/report';
import { getConnectedClientsCount } from '../services/websocket';

const router = Router();

router.get('/health', (req: Request, res: Response) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    wsClients: getConnectedClientsCount(),
    message: '高速公路运营管理系统运行正常'
  });
});

router.post('/api/events', (req: Request, res: Response) => {
  try {
    const result = submitEventDetection(req.body);
    res.status(201).json({
      success: true,
      message: '事件检测数据已接收，工单已生成',
      data: result
    });
  } catch (e: any) {
    res.status(400).json({ success: false, error: e.message });
  }
});

router.get('/api/events/:id', (req: Request, res: Response) => {
  const event = getEventById(req.params.id);
  if (!event) {
    return res.status(404).json({ success: false, error: '事件不存在' });
  }
  res.json({ success: true, data: event });
});

router.get('/api/events', (req: Request, res: Response) => {
  const result = listEvents({
    highwayId: req.query.highwayId as string,
    eventType: req.query.eventType as any,
    severity: req.query.severity as any,
    status: req.query.status as string,
    startDate: req.query.startDate as string,
    endDate: req.query.endDate as string,
    page: parseInt(req.query.page as string) || 1,
    pageSize: parseInt(req.query.pageSize as string) || 20
  });
  res.json({ success: true, ...result });
});

router.get('/api/workorders/:id', (req: Request, res: Response) => {
  const wo = getWorkOrderById(req.params.id);
  if (!wo) {
    return res.status(404).json({ success: false, error: '工单不存在' });
  }
  res.json({ success: true, data: wo });
});

router.patch('/api/workorders/:id/status', (req: Request, res: Response) => {
  const ok = updateWorkOrderStatus(req.params.id, req.body.status, req.body);
  res.json({ success: ok, message: ok ? '状态已更新' : '更新失败' });
});

router.get('/api/workorders', (req: Request, res: Response) => {
  const result = listWorkOrders({
    highwayId: req.query.highwayId as string,
    eventType: req.query.eventType as any,
    status: req.query.status as any,
    startDate: req.query.startDate as string,
    endDate: req.query.endDate as string,
    page: parseInt(req.query.page as string) || 1,
    pageSize: parseInt(req.query.pageSize as string) || 20
  });
  res.json({ success: true, ...result });
});

router.post('/api/disposal', (req: Request, res: Response) => {
  try {
    const result = submitDisposalResult(req.body);
    res.status(201).json({
      success: true,
      message: '处置结果已提交，复盘记录和账单已生成',
      data: result
    });
  } catch (e: any) {
    res.status(400).json({ success: false, error: e.message });
  }
});

router.get('/api/disposal/workorder/:workOrderId', (req: Request, res: Response) => {
  const dr = getDisposalByWorkOrderId(req.params.workOrderId);
  res.json({ success: true, data: dr });
});

router.get('/api/review/event/:eventId', (req: Request, res: Response) => {
  const rev = getReviewByEventId(req.params.eventId);
  res.json({ success: true, data: rev });
});

router.get('/api/hazards', (req: Request, res: Response) => {
  const result = listRiskHazards({
    highwayId: req.query.highwayId as string,
    status: req.query.status as string,
    riskLevel: req.query.riskLevel as string,
    eventType: req.query.eventType as any
  });
  res.json({ success: true, ...result });
});

router.patch('/api/hazards/:id/resolve', (req: Request, res: Response) => {
  const ok = resolveRiskHazard(req.params.id, req.body.maintenanceNote || '');
  res.json({ success: ok, message: ok ? '隐患已标记为已处理' : '处理失败' });
});

router.get('/api/controlplans/:id', (req: Request, res: Response) => {
  const cp = getControlPlanById(req.params.id);
  if (!cp) {
    return res.status(404).json({ success: false, error: '管制方案不存在' });
  }
  res.json({ success: true, data: cp });
});

router.get('/api/controlplans/workorder/:workOrderId', (req: Request, res: Response) => {
  const cp = getControlPlanByWorkOrderId(req.params.workOrderId);
  res.json({ success: true, data: cp });
});

router.get('/api/controlplans', (req: Request, res: Response) => {
  const list = listControlPlans({
    status: req.query.status as string,
    startDate: req.query.startDate as string,
    endDate: req.query.endDate as string
  });
  res.json({ success: true, list, total: list.length });
});

router.patch('/api/controlplans/:id/cancel', (req: Request, res: Response) => {
  const ok = cancelControlPlan(req.params.id);
  res.json({ success: ok, message: ok ? '管制方案已取消' : '取消失败' });
});

router.get('/api/bills/:id', (req: Request, res: Response) => {
  const bill = getBillById(req.params.id);
  if (!bill) {
    return res.status(404).json({ success: false, error: '账单不存在' });
  }
  res.json({ success: true, data: bill });
});

router.get('/api/bills/workorder/:workOrderId', (req: Request, res: Response) => {
  const bills = getBillsByWorkOrderId(req.params.workOrderId);
  res.json({ success: true, data: bills });
});

router.patch('/api/bills/:id/status', (req: Request, res: Response) => {
  const ok = updateBillStatus(req.params.id, req.body.status);
  res.json({ success: ok, message: ok ? '账单状态已更新' : '更新失败' });
});

router.get('/api/bills', (req: Request, res: Response) => {
  const result = listBills({
    highwayId: req.query.highwayId as string,
    unitId: req.query.unitId as string,
    status: req.query.status as any,
    settlementPeriod: req.query.settlementPeriod as string,
    startDate: req.query.startDate as string,
    endDate: req.query.endDate as string,
    page: parseInt(req.query.page as string) || 1,
    pageSize: parseInt(req.query.pageSize as string) || 50
  });
  res.json({ success: true, ...result });
});

router.post('/api/settlements', (req: Request, res: Response) => {
  try {
    const id = createSettlement({
      period: req.body.period,
      highwayId: req.body.highwayId
    });
    res.status(201).json({ success: true, message: '结算单已生成', data: { id } });
  } catch (e: any) {
    res.status(400).json({ success: false, error: e.message });
  }
});

router.get('/api/settlements/:id', (req: Request, res: Response) => {
  const s = getSettlementById(req.params.id);
  if (!s) {
    return res.status(404).json({ success: false, error: '结算单不存在' });
  }
  res.json({ success: true, data: s });
});

router.get('/api/settlements', (req: Request, res: Response) => {
  const list = listSettlements({
    period: req.query.period as string,
    highwayId: req.query.highwayId as string,
    status: req.query.status as string
  });
  res.json({ success: true, list, total: list.length });
});

router.post('/api/reports/generate', (req: Request, res: Response) => {
  const report = generateDailyReport(req.body.date, req.body.area);
  res.status(201).json({ success: true, message: '报表已生成', data: report });
});

router.get('/api/reports/:id', (req: Request, res: Response) => {
  const r = getReportById(req.params.id);
  if (!r) {
    return res.status(404).json({ success: false, error: '报表不存在' });
  }
  res.json({ success: true, data: r });
});

router.get('/api/reports', (req: Request, res: Response) => {
  const result = listReports({
    startDate: req.query.startDate as string,
    endDate: req.query.endDate as string,
    area: req.query.area as string,
    page: parseInt(req.query.page as string) || 1,
    pageSize: parseInt(req.query.pageSize as string) || 30
  });
  res.json({ success: true, ...result });
});

router.get('/api/reports/export/csv', (req: Request, res: Response) => {
  const date = req.query.date as string;
  const area = req.query.area as string;
  if (!date) {
    return res.status(400).json({ success: false, error: '请指定日期参数' });
  }
  const csv = exportReportCSV(date, area);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="daily_report_${date}.csv"`);
  res.send(csv);
});

router.get('/api/reports/export/json', (req: Request, res: Response) => {
  const date = req.query.date as string;
  const area = req.query.area as string;
  if (!date) {
    return res.status(400).json({ success: false, error: '请指定日期参数' });
  }
  const json = exportReportJSON(date, area);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="daily_report_${date}.json"`);
  res.send(json);
});

router.get('/api/rescue-units', (req: Request, res: Response) => {
  const list = listRescueUnits({
    highwayId: req.query.highwayId as string,
    type: req.query.type as string,
    availableOnly: req.query.availableOnly === 'true'
  });
  res.json({ success: true, list, total: list.length });
});

router.get('/api/highways', (req: Request, res: Response) => {
  const list = listHighways();
  res.json({ success: true, list, total: list.length });
});

router.get('/api/vms-boards', (req: Request, res: Response) => {
  const list = listVMSBoards(req.query.highwayId as string);
  res.json({ success: true, list, total: list.length });
});

export default router;
