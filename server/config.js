const env = process.env
const production = env.NODE_ENV === 'production'
if (production && !env.JWT_SECRET) throw new Error('JWT_SECRET is required in production')

export const config = {
  port: Number(env.PORT || 3000),
  services: (env.SERVICES || 'api,sync,worker').split(','),
  syncUrl: env.SYNC_URL || '', // internal address of the sync service, when it runs separately
  publicSyncUrl: env.PUBLIC_SYNC_URL || '', // websocket address browsers use, when separate
  jwtSecret: env.JWT_SECRET || 'dev-secret-do-not-use-in-production',
  databaseUrl: env.DATABASE_URL || '',
  dataDir: env.DATA_DIR || './data',
  redisUrl: env.REDIS_URL || '',
  evalHooks: env.EVAL_HOOKS === '1' || env.EVAL_HOOKS === 'true',
  llmKey: env.LLM_API_KEY || '',
  llmBaseUrl: env.LLM_BASE_URL || 'https://api.openai.com/v1',
  llmModel: env.LLM_MODEL || '',
  llmMock: env.LLM_MOCK === '1',
}
