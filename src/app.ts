import express from 'express';
import http from 'http';
import cors from 'cors';
import { initDatabase } from './database';
import { initWebSocketServer, broadcastSystemAlert } from './services/websocket';
import { initScheduledReports } from './services/report';
import routes from './routes';

const PORT = process.env.PORT ? parseInt(process.env.PORT) : 3000;

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

app.use((req, res, next) => {
  console.log(`[HTTP] ${req.method} ${req.url}`);
  next();
});

app.use(routes);

app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error('[错误]', err);
  res.status(500).json({
    success: false,
    error: '服务器内部错误',
    message: err.message
  });
});

const server = http.createServer(app);

initDatabase();
initWebSocketServer(server);
initScheduledReports();

server.listen(PORT, () => {
  console.log('');
  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║      高速公路运营管理系统 - 服务启动成功                       ║');
  console.log('╠══════════════════════════════════════════════════════════════╣');
  console.log(`║  HTTP服务:    http://localhost:${PORT}                           ║`);
  console.log(`║  WebSocket:   ws://localhost:${PORT}/ws                         ║`);
  console.log(`║  健康检查:    GET /health                                      ║`);
  console.log('╠══════════════════════════════════════════════════════════════╣');
  console.log('║  主要功能模块:                                                ║');
  console.log('║  ✓ 事件检测数据接收 (POST /api/events)                        ║');
  console.log('║  ✓ 应急处置工单自动生成与智能分配                              ║');
  console.log('║  ✓ 临时交通管制方案自动生成与推送                              ║');
  console.log('║  ✓ 处置结果上传与复盘记录 (POST /api/disposal)                ║');
  console.log('║  ✓ 30天重复事件高风险隐患自动标记                              ║');
  console.log('║  ✓ 费用自动计算与电子账单 / 对账结算                          ║');
  console.log('║  ✓ 每日凌晨自动生成运营报表 (02:00)                           ║');
  console.log('║  ✓ 按日期/区域导出报表 (CSV/JSON)                             ║');
  console.log('║  ✓ 实时WebSocket消息推送 (路政/交警/救援/运营)                ║');
  console.log('╚══════════════════════════════════════════════════════════════╝');
  console.log('');

  setTimeout(() => {
    broadcastSystemAlert('高速公路运营管理系统已启动，所有服务正常运行', 'info');
  }, 1000);
});

process.on('SIGINT', () => {
  console.log('\n正在关闭服务...');
  server.close(() => {
    console.log('服务已关闭');
    process.exit(0);
  });
});

export { app, server };
