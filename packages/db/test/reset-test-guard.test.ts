import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';

const scriptPath = path.resolve(__dirname, '../../../scripts/migrations.sh');

// The script runs against a stand-in `psql` that only records its arguments, so
// a broken guard shows up as a recorded call instead of a dropped database.
describe('migrations.sh reset-test', () => {
  let workDir: string;
  let psqlLog: string;

  before(() => {
    workDir = mkdtempSync(path.join(tmpdir(), 'fairsplit-reset-test-'));
    psqlLog = path.join(workDir, 'psql.log');
    const fakePsql = path.join(workDir, 'psql');
    writeFileSync(fakePsql, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$PSQL_LOG"\n');
    chmodSync(fakePsql, 0o755);
  });

  beforeEach(() => {
    rmSync(psqlLog, { force: true });
  });

  after(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  function resetTest(databaseUrl: string) {
    const result = spawnSync('bash', [scriptPath, 'reset-test'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${workDir}:${process.env.PATH ?? ''}`,
        PSQL_LOG: psqlLog,
        TEST_DATABASE_URL: databaseUrl,
      },
    });
    return {
      status: result.status,
      stderr: result.stderr,
      psqlCalls: existsSync(psqlLog) ? readFileSync(psqlLog, 'utf8') : '',
    };
  }

  it('refuses a database that is not named as a test database', () => {
    const databaseUrls = [
      'postgresql://postgres:postgres@localhost:5433/fairsplit?schema=public',
      'postgresql://postgres:postgres@localhost:5433/fairsplit_test/fairsplit',
      'postgresql://postgres:postgres@localhost:5433/',
      'postgresql://postgres:postgres@localhost:5433',
    ];

    for (const databaseUrl of databaseUrls) {
      const result = resetTest(databaseUrl);
      assert.notEqual(result.status, 0, databaseUrl);
      assert.match(result.stderr, /refusing to reset/, databaseUrl);
      assert.equal(result.psqlCalls, '', databaseUrl);
    }
  });

  it('refuses a remote host even when the URL mentions a local one', () => {
    const databaseUrls = [
      'postgresql://postgres:postgres@db.example.com:5432/fairsplit_test',
      'postgresql://localhost:postgres@db.example.com:5432/fairsplit_test',
      'postgresql://postgres:postgres@localhost.example.com:5432/fairsplit_test',
      'postgresql://postgres:postgres@127.0.0.1.example.com:5432/fairsplit_test',
      'postgresql://postgres:postgres@localhost,db.example.com/fairsplit_test',
    ];

    for (const databaseUrl of databaseUrls) {
      const result = resetTest(databaseUrl);
      assert.notEqual(result.status, 0, databaseUrl);
      assert.match(result.stderr, /refusing to reset/, databaseUrl);
      assert.equal(result.psqlCalls, '', databaseUrl);
    }
  });

  it('rebuilds a local test database', () => {
    const databaseUrls = [
      'postgresql://postgres:postgres@localhost:5433/fairsplit_test?schema=public',
      'postgresql://postgres@127.0.0.1:5432/fairsplit_test',
      'postgresql://postgres@[::1]:5432/fairsplit_test',
    ];

    for (const databaseUrl of databaseUrls) {
      rmSync(psqlLog, { force: true });
      const result = resetTest(databaseUrl);
      assert.equal(result.status, 0, `${databaseUrl}: ${result.stderr}`);
      assert.match(result.psqlCalls, /DROP DATABASE IF EXISTS fairsplit_test;/, databaseUrl);
    }
  });
});
