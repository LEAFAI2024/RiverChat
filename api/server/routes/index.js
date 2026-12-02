const accessPermissions = require('./accessPermissions');
const assistants = require('./assistants');
const categories = require('./categories');
const adminAuth = require('./admin/auth');
const adminAgents = require('./admin/agents');
const adminConfig = require('./admin/config');
const adminCodeEnvironments = require('./admin/code');
const codeEnvironments = require('./code-environments');
const adminVoice = require('./admin/voice');
const adminWhatsAppCompanyLines = require('./admin/whatsapp-company-lines');
const adminLeafLogin = require('./admin/leaf-login');
const adminRcAccounts = require('./admin/rc-accounts');
const adminActionGovernance = require('./admin/action-governance');
const adminCompanyMailboxes = require('./admin/company-mailboxes');
const companyEmail = require('./company-email');
const filex = require('./filex');
const adminLangfuse = require('./admin/langfuse');
const adminGrants = require('./admin/grants');
const adminGroups = require('./admin/groups');
const adminRoles = require('./admin/roles');
const adminSkills = require('./admin/skills');
const adminUsers = require('./admin/users');
const administration = require('./admin/administration');
const organizations = require('./admin/organizations');
const adminAuditLog = require('./admin/audit');
const adminUsage = require('./admin/usage');
const pmsIntegrations = require('./integrations/pms');
const endpoints = require('./endpoints');
const staticRoute = require('./static');
const messages = require('./messages');
const memories = require('./memories');
const presets = require('./presets');
const projects = require('./projects');
const prompts = require('./prompts');
const schedules = require('./schedules');
const todos = require('./todos');
const calendar = require('./calendar');
const workspace = require('./workspace');
const notebook = require('./notebook');
const skills = require('./skills');
const balance = require('./balance');
const actions = require('./actions');
const apiKeys = require('./apiKeys');
const banner = require('./banner');
const openapi = require('./openapi');
const search = require('./search');
const models = require('./models');
const convos = require('./convos');
const pullRequests = require('./pullRequests');
const traces = require('./traces');
const config = require('./config');
const agents = require('./agents');
const roles = require('./roles');
const oauth = require('./oauth');
const files = require('./files');
const share = require('./share');
const tags = require('./tags');
const auth = require('./auth');
const keys = require('./keys');
const user = require('./user');
const mcp = require('./mcp');
const rum = require('./rum');
const insights = require('./insights');
const onlyoffice = require('./onlyoffice');

module.exports = {
  pullRequests,
  insights,
  onlyoffice,
  rum,
  mcp,
  auth,
  adminAuth,
  adminAgents,
  adminConfig,
  adminCodeEnvironments,
  codeEnvironments,
  adminVoice,
  adminWhatsAppCompanyLines,
  adminLeafLogin,
  adminRcAccounts,
  adminActionGovernance,
  adminCompanyMailboxes,
  companyEmail,
  filex,
  adminLangfuse,
  adminGrants,
  adminGroups,
  adminRoles,
  adminSkills,
  adminUsers,
  administration,
  organizations,
  adminAuditLog,
  adminUsage,
  pmsIntegrations,
  keys,
  apiKeys,
  user,
  tags,
  roles,
  oauth,
  files,
  share,
  banner,
  openapi,
  agents,
  convos,
  traces,
  search,
  config,
  models,
  prompts,
  projects,
  schedules,
  todos,
  calendar,
  workspace,
  notebook,
  skills,
  actions,
  presets,
  balance,
  messages,
  memories,
  endpoints,
  assistants,
  categories,
  staticRoute,
  accessPermissions,
};
