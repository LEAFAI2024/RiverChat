const path = require('node:path');
const winston = require('winston');
const { getLogDirectory } = require('@librechat/data-schemas');
require('winston-daily-rotate-file');

const statusLogger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(winston.format.timestamp(), winston.format.json()),
  transports: [
    new winston.transports.DailyRotateFile({
      filename: path.join(getLogDirectory(), 'whatsapp-status-%DATE%.log'),
      datePattern: 'YYYY-MM-DD',
      zippedArchive: true,
      maxSize: '20m',
      maxFiles: '30d',
      level: 'info',
    }),
  ],
});

statusLogger.on('error', (error) => {
  process.emitWarning(
    JSON.stringify({
      event: 'whatsapp_status_log_write_failed',
      ...(typeof error.code === 'string' ? { errorCode: error.code } : {}),
    }),
    { code: 'WHATSAPP_STATUS_LOG_WRITE_FAILED' },
  );
});

module.exports = function reportWhatsAppStatus(event) {
  statusLogger.info({
    message: 'WhatsApp status diagnostic',
    event: 'whatsapp_status',
    ...event,
  });
};

statusLogger.info({
  message: 'WhatsApp status diagnostic',
  event: 'whatsapp_status',
  source: 'server_lifecycle',
  surface: 'connection',
  status: 'api_instance_started',
  recordedAt: new Date().toISOString(),
  observedAt: new Date().toISOString(),
  instance: process.env.HOSTNAME,
  pid: process.pid,
});
