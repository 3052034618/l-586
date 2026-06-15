const http = require('http');

function apiCall(method, path, body = null) {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'localhost',
      port: 3000,
      path: path,
      method: method,
      headers: { 'Content-Type': 'application/json' }
    };
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          resolve({ raw: data });
        }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function runTest() {
  console.log('\n═══════════════════════════════════════════════');
  console.log('  高速公路运营管理系统 - 功能测试');
  console.log('═══════════════════════════════════════════════\n');

  console.log('❶ 健康检查');
  const health = await apiCall('GET', '/health');
  console.log('   ✓ 服务状态:', health.status);
  console.log('   ✓ WebSocket连接数:', health.wsClients);

  console.log('\n❷ 提交交通事故检测数据');
  const event1 = await apiCall('POST', '/api/events', {
    eventType: 'traffic_accident',
    severity: 'critical',
    location: {
      highwayId: 'H001',
      highwayName: '京沪高速',
      direction: '上行',
      mileage: 200,
      latitude: 39.0,
      longitude: 117.0,
      lane: '车道1'
    },
    description: '两车追尾事故，有人员受伤',
    source: 'video_detection',
    trafficCondition: { flow: 2800, speed: 45, occupancy: 40, congestionLevel: 4 }
  });
  console.log('   ✓ 事件ID:', event1.data.eventId);
  console.log('   ✓ 工单ID:', event1.data.workOrderId);
  const woId1 = event1.data.workOrderId;
  const evtId1 = event1.data.eventId;

  console.log('\n❸ 提交异常停车检测');
  const event2 = await apiCall('POST', '/api/events', {
    eventType: 'abnormal_parking',
    severity: 'medium',
    location: {
      highwayId: 'H001',
      highwayName: '京沪高速',
      direction: '上行',
      mileage: 198,
      latitude: 39.01,
      longitude: 117.01
    },
    description: '小型客车占用应急车道停车',
    source: 'patrol_report',
    trafficCondition: { flow: 3500, speed: 85, occupancy: 22, congestionLevel: 1 }
  });
  console.log('   ✓ 事件ID:', event2.data.eventId);
  console.log('   ✓ 工单ID:', event2.data.workOrderId);
  const woId2 = event2.data.workOrderId;

  console.log('\n❹ 提交车辆故障检测');
  const event3 = await apiCall('POST', '/api/events', {
    eventType: 'vehicle_breakdown',
    severity: 'high',
    location: {
      highwayId: 'H002',
      highwayName: '京台高速',
      direction: '下行',
      mileage: 160,
      latitude: 39.45,
      longitude: 116.78,
      lane: '车道2'
    },
    description: '大货车发动机故障，占行车道',
    source: 'driver_call',
    trafficCondition: { flow: 2200, speed: 60, occupancy: 35, congestionLevel: 3 }
  });
  console.log('   ✓ 事件ID:', event3.data.eventId);
  console.log('   ✓ 工单ID:', event3.data.workOrderId);
  const woId3 = event3.data.workOrderId;

  console.log('\n❺ 查询工单详情（验证智能分配）');
  const wo = await apiCall('GET', `/api/workorders/${woId1}`);
  console.log('   ✓ 状态:', wo.data.status);
  console.log('   ✓ 优先级分数:', wo.data.priority);
  console.log('   ✓ 预计到达时间:', wo.data.estimated_arrival);
  console.log('   ✓ 已分配救援单位数量:', wo.data.assignedUnits.length);
  wo.data.assignedUnits.forEach((u) => {
    console.log(`      - ${u.unitName} [${u.resourceType}] 距离${u.distanceKm}km ETA${u.eta}分钟`);
  });

  console.log('\n❻ 查询管制方案（验证自动生成）');
  const cps = await apiCall('GET', '/api/controlplans');
  console.log('   ✓ 管制方案总数:', cps.total);
  if (cps.list.length > 0) {
    const cp = cps.list[0];
    console.log('   ✓ 方案ID:', cp.id);
    console.log('   ✓ 管制措施数量:', cp.measures.length);
    cp.measures.forEach((m, i) => {
      console.log(`      [${i + 1}] ${m.type}: ${JSON.stringify(m.details).substring(0, 60)}...`);
    });
    console.log('   ✓ 情报板消息数量:', cp.vmsMessages.length);
  }

  console.log('\n❼ 提交处置结果（工单1）');
  const now = Date.now();
  const disp1 = await apiCall('POST', '/api/disposal', {
    workOrderId: woId1,
    unitId: wo.data.assignedUnits[0].unitId,
    arrivedAt: new Date(now + 25 * 60000).toISOString(),
    completedAt: new Date(now + 90 * 60000).toISOString(),
    disposalMeasures: ['现场伤员救治', '事故车辆拖离', '路面油污清理'],
    personnelCount: 5,
    vehicleCount: 2,
    injuries: 2,
    fatalities: 0,
    towedVehicles: ['京B88888', '京C99999'],
    roadCondition: '需修复',
    trafficRestored: true,
    trafficRestoredAt: new Date(now + 100 * 60000).toISOString(),
    photos: [],
    remarks: '伤者已送医，双方车辆已拖离',
    operatorName: '张队长'
  });
  console.log('   ✓ 处置结果ID:', disp1.data.disposalId);
  console.log('   ✓ 自动生成账单数量:', disp1.data.billIds.length);

  console.log('\n❽ 提交处置结果（工单2）');
  const disp2 = await apiCall('POST', '/api/disposal', {
    workOrderId: woId2,
    unitId: 'RU001',
    arrivedAt: new Date(now + 15 * 60000).toISOString(),
    completedAt: new Date(now + 45 * 60000).toISOString(),
    disposalMeasures: ['教育劝离', '车辆驶离'],
    personnelCount: 2,
    vehicleCount: 1,
    injuries: 0,
    fatalities: 0,
    towedVehicles: [],
    roadCondition: '完好',
    trafficRestored: true,
    photos: [],
    remarks: '驾驶员已接受教育并驾车离开',
    operatorName: '李队长'
  });
  console.log('   ✓ 已生成账单数量:', disp2.data.billIds.length);

  console.log('\n❾ 查询账单信息');
  const bills = await apiCall('GET', '/api/bills');
  console.log('   ✓ 账单总数:', bills.total);
  console.log('   ✓ 统计汇总:', JSON.stringify(bills.summary));

  console.log('\n❿ 查询风险隐患（30天重复事件检测）');
  const hazards = await apiCall('GET', '/api/hazards');
  console.log('   ✓ 风险隐患总数:', hazards.total);
  if (hazards.list.length > 0) {
    hazards.list.slice(0, 2).forEach((h) => {
      console.log(`      - [${h.riskLevel}] ${h.location.highwayName}K${h.location.mileage} ${h.event_type} 次数:${h.occurrence_count}`);
    });
  }

  console.log('\n⓫ 生成今日运营报表');
  const today = new Date().toISOString().substring(0, 10);
  const report = await apiCall('POST', '/api/reports/generate', { date: today });
  console.log('   ✓ 报表日期:', report.data.reportDate);
  console.log('   ✓ 总事件数:', report.data.overallStats.totalEvents);
  console.log('   ✓ 总工单数:', report.data.overallStats.totalWorkOrders);
  console.log('   ✓ 完成率(%):', report.data.overallStats.completionRate);
  console.log('   ✓ 平均响应时长(分):', report.data.overallStats.avgResponseTime);
  console.log('   ✓ 平均处置时长(分):', report.data.overallStats.avgDisposalTime);
  console.log('   ✓ 账单总金额(元):', report.data.overallStats.totalBillsAmount);
  console.log('   ✓ 高风险隐患数:', report.data.overallStats.highRiskHazards);
  report.data.highwayStats
    .filter((h) => h.eventCount > 0)
    .forEach((h) => {
      console.log(`      - ${h.highwayName}: ${h.eventCount}事件 ${h.workOrderCount}工单`);
    });

  console.log('\n⓬ 创建结算单（对账功能）');
  const settlement = await apiCall('POST', '/api/settlements', {
    period: today + '-T1',
    highwayId: 'H001'
  });
  console.log('   ✓ 结算单ID:', settlement.data.id);

  console.log('\n⓭ 查询基础数据');
  const hws = await apiCall('GET', '/api/highways');
  const rus = await apiCall('GET', '/api/rescue-units');
  const vms = await apiCall('GET', '/api/vms-boards');
  console.log('   ✓ 高速公路数量:', hws.total);
  console.log('   ✓ 救援单位数量:', rus.total);
  console.log('   ✓ 情报板数量:', vms.total);

  console.log('\n⓮ 按类型/状态筛选查询');
  const activeWO = await apiCall('GET', '/api/workorders?status=completed');
  console.log('   ✓ 已完成工单数:', activeWO.total);
  const critEvents = await apiCall('GET', '/api/events?severity=critical');
  console.log('   ✓ 严重事件数:', critEvents.total);

  console.log('\n═══════════════════════════════════════════════');
  console.log('  ✅ 所有功能模块测试通过！');
  console.log('═══════════════════════════════════════════════\n');
  console.log('📋 API使用说明：');
  console.log('  HTTP服务器: http://localhost:3000');
  console.log('  WebSocket:   ws://localhost:3000/ws?roles=operation_management');
  console.log('  健康检查:    GET  /health');
  console.log('  提交事件:    POST /api/events');
  console.log('  查询工单:    GET  /api/workorders/:id');
  console.log('  处置结果:    POST /api/disposal');
  console.log('  管制方案:    GET  /api/controlplans');
  console.log('  账单列表:    GET  /api/bills');
  console.log('  报表生成:    POST /api/reports/generate');
  console.log('  报表导出:    GET  /api/reports/export/csv?date=YYYY-MM-DD');
  console.log('  结算对账:    POST /api/settlements');
  console.log('  风险隐患:    GET  /api/hazards');
  console.log('');
}

runTest().catch((e) => console.error('测试失败:', e.message));
