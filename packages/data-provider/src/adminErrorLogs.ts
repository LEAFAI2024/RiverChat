export interface AdminErrorLogRecord {
  timestamp: string;
  source: string;
  errorName: string;
  errorCode: string | null;
  requestId: string | null;
}

export interface AdminErrorLogPage {
  records: AdminErrorLogRecord[];
  total: number;
  limit: number;
  offset: number;
  retentionDays: number;
  rawDetailsExposed: false;
}

export interface AdminErrorLogQuery {
  from: string;
  to: string;
  source?: string;
  limit: number;
  offset: number;
}
