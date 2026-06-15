import { WebSocketServer, WebSocket } from 'ws';
import type { WSMessage, NotificationRole } from '../types';
import { getDatabase } from '../database';

let wss: WebSocketServer;
const connectedClients = new Map<string, { ws: WebSocket; roles: NotificationRole[]; unitId?: string }>();

export function initWebSocketServer(server: any): void {
  wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws, req) => {
    const clientId = `client_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const url = new URL(req.url || '/', 'http://localhost');
    const roles = (url.searchParams.get('roles') || 'operation_management').split(',') as NotificationRole[];
    const unitId = url.searchParams.get('unitId') || undefined;

    connectedClients.set(clientId, { ws, roles, unitId });

    console.log(`[WS] 客户端已连接: ${clientId}, 角色: [${roles.join(', ')}]`);

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', timestamp: new Date().toISOString() }));
        }
      } catch (e) {
        console.error('[WS] 消息解析失败:', e);
      }
    });

    ws.on('close', () => {
      connectedClients.delete(clientId);
      console.log(`[WS] 客户端已断开: ${clientId}`);
    });

    ws.on('error', (err) => {
      console.error(`[WS] 客户端错误 ${clientId}:`, err.message);
    });

    ws.send(JSON.stringify({
      type: 'system',
      action: 'connected',
      data: { clientId, roles, message: '连接成功' },
      timestamp: new Date().toISOString(),
      recipients: []
    }));
  });

  console.log('[WS] WebSocket服务器已启动: /ws');
}

export function pushMessage(message: Omit<WSMessage, 'timestamp'>): void {
  const db = getDatabase();
  const fullMessage: WSMessage = {
    ...message,
    timestamp: new Date()
  };

  db.prepare(`
    INSERT INTO notifications (message_type, action, data, recipients)
    VALUES (?, ?, ?, ?)
  `).run(
    fullMessage.type,
    fullMessage.action,
    JSON.stringify(fullMessage.data),
    JSON.stringify(fullMessage.recipients)
  );

  const msgStr = JSON.stringify({
    ...fullMessage,
    timestamp: fullMessage.timestamp.toISOString()
  });

  connectedClients.forEach((client, clientId) => {
    const shouldReceive = shouldSendToClient(client, fullMessage);
    if (shouldReceive && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(msgStr);
    }
  });

  console.log(`[WS] 推送消息: type=${fullMessage.type}, action=${fullMessage.action}, recipients=${fullMessage.recipients.join(',')}`);
}

function shouldSendToClient(client: { roles: NotificationRole[]; unitId?: string }, msg: WSMessage): boolean {
  if (msg.recipients.length === 0) return true;
  if (msg.recipients.includes('all')) return true;

  for (const recipient of msg.recipients) {
    if (client.roles.includes(recipient as NotificationRole)) {
      return true;
    }
    if (recipient.startsWith('unit:') && client.unitId && recipient === `unit:${client.unitId}`) {
      return true;
    }
  }
  return false;
}

export function getConnectedClientsCount(): number {
  return connectedClients.size;
}

export function broadcastSystemAlert(message: string, level: 'info' | 'warning' | 'critical' = 'info'): void {
  pushMessage({
    type: 'system',
    action: 'alert',
    data: { message, level },
    recipients: ['all']
  });
}
