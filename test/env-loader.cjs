const { expect } = require('chai');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadEnv } = require('../lib/env.cjs');

describe('environment loader', function () {
  it('loads assignments, quotes, and export prefixes without overriding existing env', function () {
    const file = path.join(os.tmpdir(), 'ratchet-env-' + process.pid + '.env');
    const names = ['RATCHET_TEST_ENV_A', 'RATCHET_TEST_ENV_B', 'RATCHET_TEST_ENV_C'];
    for (const n of names) delete process.env[n];
    process.env.RATCHET_TEST_ENV_C = 'already-set';
    fs.writeFileSync(file, [
      '# comment',
      'RATCHET_TEST_ENV_A=plain',
      'export RATCHET_TEST_ENV_B="two words"',
      'RATCHET_TEST_ENV_C=file-value',
      '',
    ].join('\n'));
    try {
      loadEnv(file);
      expect(process.env.RATCHET_TEST_ENV_A).to.equal('plain');
      expect(process.env.RATCHET_TEST_ENV_B).to.equal('two words');
      expect(process.env.RATCHET_TEST_ENV_C).to.equal('already-set');
    } finally {
      fs.unlinkSync(file);
      for (const n of names) delete process.env[n];
    }
  });
});
