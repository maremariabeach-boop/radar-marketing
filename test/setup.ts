// IMPORTANT: this file runs before each test file's imports execute.
// We rewrite DATABASE_URL and REDIS_URL here so per-worker isolation is
// applied before any service module constructs a Prisma/Redis client.

import dotenv from 'dotenv';
import path from 'path';
import {afterAll, afterEach, beforeAll, vi} from 'vitest';

dotenv.config({path: path.resolve(__dirname, '../.env')});

// Vitest assigns each worker a 1-based pool id; defaults to "1" for single-worker runs.
const workerId = process.env.VITEST_POOL_ID || '1';

if (process.env.DATABASE_URL) {
  const url = new URL(process.env.DATABASE_URL);
  const baseDb = url.pathname.replace(/^\//, '') || 'plunk_test';
  url.pathname = `/${baseDb}_w${workerId}`;
  process.env.DATABASE_URL = url.toString();
  // Mirror onto DIRECT_DATABASE_URL so prisma migrate uses the same worker DB.
  if (process.env.DIRECT_DATABASE_URL) {
    const direct = new URL(process.env.DIRECT_DATABASE_URL);
    direct.pathname = `/${baseDb}_w${workerId}`;
    process.env.DIRECT_DATABASE_URL = direct.toString();
  }
}

if (process.env.REDIS_URL) {
  const url = new URL(process.env.REDIS_URL);
  url.pathname = `/${(parseInt(workerId, 10) - 1) % 16}`;
  process.env.REDIS_URL = url.toString();
}

process.env.NODE_ENV = 'test';

// Keep the JWT placeholder for local runs without a .env. AWS credentials and
// endpoint overrides are assigned unconditionally below so a developer's shell or
// .env can never point the test runner at a real account.
const TEST_ENV_DEFAULTS: Record<string, string> = {
  JWT_SECRET: 'test-jwt-secret-key-for-testing',
};

for (const [key, value] of Object.entries(TEST_ENV_DEFAULTS)) {
  // Empty strings count as unset — validateEnv treats "" as missing.
  if (!process.env[key]) {
    process.env[key] = value;
  }
}

// Never inherit credentials or endpoints from a developer's .env/profile during
// tests. AWS clients are additionally mocked below, while the network guard allows
// only loopback and Unix-socket connections (for the disposable DB and Redis).
Object.assign(process.env, {
  AWS_SES_ACCESS_KEY_ID: 'test-ses-access-key-id',
  AWS_SES_SECRET_ACCESS_KEY: 'test-ses-secret-access-key',
  AWS_SES_REGION: 'us-east-1',
  AWS_ACCESS_KEY_ID: 'test-aws-access-key-id',
  AWS_SECRET_ACCESS_KEY: 'test-aws-secret-access-key',
  AWS_SESSION_TOKEN: 'test-aws-session-token',
  AWS_REGION: 'us-east-1',
  AWS_DEFAULT_REGION: 'us-east-1',
  AWS_EC2_METADATA_DISABLED: 'true',
  AWS_ENDPOINT_URL: 'http://127.0.0.1:1',
  AWS_ENDPOINT_URL_SES: 'http://127.0.0.1:1',
  AWS_ENDPOINT_URL_S3: 'http://127.0.0.1:1',
  S3_ACCESS_KEY_ID: '',
  S3_ACCESS_KEY_SECRET: '',
  S3_ENDPOINT: 'http://127.0.0.1:9000',
  STRIPE_SK: '',
  STRIPE_WEBHOOK_SECRET: '',
  NTFY_URL: '',
});

// Fail closed if a service bypasses its per-test mock. This provides a second
// barrier in addition to the no-external-network setup file.
vi.mock('@aws-sdk/client-ses', () => {
  const blocked = (operation: string) =>
    vi.fn().mockRejectedValue(new Error(`AWS SES ${operation} is disabled in the test environment; mock SESService.`));

  class SESMock {
    sendRawEmail = blocked('SendRawEmail');
    getIdentityDkimAttributes = blocked('GetIdentityDkimAttributes');
    getIdentityMailFromDomainAttributes = blocked('GetIdentityMailFromDomainAttributes');
    getIdentityVerificationAttributes = blocked('GetIdentityVerificationAttributes');
    getSendQuota = blocked('GetSendQuota');
    deleteIdentity = blocked('RemoveIdentity');
    setIdentityFeedbackForwardingEnabled = blocked('SetIdentityFeedbackForwardingEnabled');
    setIdentityMailFromDomain = blocked('SetIdentityMailFromDomain');
    verifyDomainDkim = blocked('VerifyDomainDkim');
  }

  return {SES: SESMock};
});

vi.mock('@aws-sdk/client-s3', () => {
  const blocked = vi.fn().mockRejectedValue(new Error('AWS S3 is disabled in the test environment; mock S3Service.'));
  class CommandMock {
    constructor(readonly input: unknown) {}
  }
  class S3ClientMock {
    send = blocked;
  }

  return {
    S3Client: S3ClientMock,
    CreateBucketCommand: CommandMock,
    HeadBucketCommand: CommandMock,
    PutBucketPolicyCommand: CommandMock,
    PutObjectCommand: CommandMock,
  };
});

// API rate limiting ships disabled so that upgrading Plunk never starts refusing a
// self-hoster's existing traffic. The suite has to exercise it regardless, so it is
// forced on here rather than defaulted above — otherwise the rate limit tests would
// assert against a middleware that returns immediately, and still pass.
process.env.RATE_LIMIT_ENABLED = 'true';

// Static import is safe: database.ts only reads env in initialize(), which runs
// in beforeAll — well after the env mutations above.
import {testDatabase} from './helpers/database';

beforeAll(async () => {
  await testDatabase.initialize();
});

afterEach(async () => {
  vi.clearAllMocks();
  vi.useRealTimers();
  await testDatabase.cleanup();
});

afterAll(async () => {
  await testDatabase.disconnect();
});
