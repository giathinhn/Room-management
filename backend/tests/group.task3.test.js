const assert = require('assert');
const path = require('path');

const {
  uploadAvatar,
  uploadGroupDocument,
  GROUP_DOCS_DIR,
  isAllowedGroupDocument,
} = require('../src/middlewares/upload.middleware');

const {
  createGroupSchema,
  updateGroupSchema,
  addMembersSchema,
  updateMemberRoleSchema,
  sendMessageSchema,
} = require('../src/validators/group.validator');

const groupRepository = require('../src/repositories/group.repository');

const SAMPLE_UUID_1 = '11111111-1111-4111-8111-111111111111';
const SAMPLE_UUID_2 = '22222222-2222-4222-8222-222222222222';
const SAMPLE_UUID_3 = '33333333-3333-4333-8333-333333333333';

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ── Upload Middleware Tests ──────────────────────────────────────────────────

test('upload middleware exports expected symbols and preserves limits', () => {
  assert.strictEqual(typeof uploadAvatar, 'object');
  assert.strictEqual(typeof uploadGroupDocument, 'object');
  assert.strictEqual(typeof isAllowedGroupDocument, 'function');
  assert.strictEqual(
    path.resolve(GROUP_DOCS_DIR),
    path.resolve(__dirname, '../uploads/group-docs')
  );
  assert.strictEqual(uploadAvatar.limits.fileSize, 2 * 1024 * 1024);
  assert.strictEqual(uploadGroupDocument.limits.fileSize, 10 * 1024 * 1024);
});

test('upload filter rejects dangerous extensions and double extensions', () => {
  const rejected = [
    ['page.html', 'text/html'],
    ['page.htm', 'text/html'],
    ['icon.svg', 'image/svg+xml'],
    ['script.js', 'application/javascript'],
    ['module.mjs', 'text/javascript'],
    ['malware.exe', 'application/x-msdownload'],
    ['deploy.sh', 'application/x-sh'],
    ['run.bat', 'application/x-bat'],
    ['run.cmd', 'application/cmd'],
    ['shell.php', 'application/x-httpd-php'],
    ['report.pdf.html', 'text/html'],
    ['report.pdf.html', 'application/pdf'],
    ['evil.pdf\0.png', 'image/png'],
    ['noext', 'application/pdf'],
    ['', 'application/pdf'],
    [null, 'application/pdf'],
    ['file.pdf', null],
  ];

  for (const [name, mime] of rejected) {
    assert.strictEqual(
      isAllowedGroupDocument(name, mime),
      false,
      `Expected rejected: ${String(name)} (${String(mime)})`
    );
  }
});

test('upload filter rejects MIME mismatches and octet-stream', () => {
  const mismatches = [
    ['evil.pdf', 'text/html'],
    ['evil.pdf', 'image/png'],
    ['evil.pdf', 'application/octet-stream'],
    ['evil.docx', 'application/octet-stream'],
    ['evil.png', 'image/svg+xml'],
    ['evil.txt', 'application/javascript'],
    ['evil.zip', 'application/x-msdownload'],
    ['evil.csv', 'text/html'],
    ['evil.pdf', ''],
  ];

  for (const [name, mime] of mismatches) {
    assert.strictEqual(
      isAllowedGroupDocument(name, mime),
      false,
      `Expected MIME mismatch rejected: ${name} (${mime})`
    );
  }
});

test('upload filter accepts valid document, image, text, and archive types', () => {
  const accepted = [
    ['spec.pdf', 'application/pdf'],
    ['REPORT.PDF', 'APPLICATION/PDF'],
    ['agenda.doc', 'application/msword'],
    ['agenda.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['sheet.xls', 'application/vnd.ms-excel'],
    ['sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['slides.ppt', 'application/vnd.ms-powerpoint'],
    ['slides.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ['diagram.png', 'image/png'],
    ['photo.jpg', 'image/jpeg'],
    ['photo.jpeg', 'image/jpg'],
    ['banner.webp', 'image/webp'],
    ['notes.txt', 'text/plain'],
    ['notes.txt', 'text/plain; charset=utf-8'],
    ['readme.md', 'text/markdown'],
    ['readme.md', 'text/plain'],
    ['data.csv', 'text/csv'],
    ['bundle.zip', 'application/zip'],
    ['bundle.zip', 'application/x-zip-compressed'],
  ];

  for (const [name, mime] of accepted) {
    assert.strictEqual(
      isAllowedGroupDocument(name, mime),
      true,
      `Expected accepted: ${name} (${mime})`
    );
  }
});

test('uploadGroupDocument fileFilter and filename generator behave safely', (_, done) => {
  const { fileFilter, storage } = uploadGroupDocument;
  fileFilter({}, { originalname: 'evil.pdf', mimetype: 'text/html' }, (err) => {
    assert.ok(err, 'Expected error for MIME mismatch');
    assert.strictEqual(err.statusCode, 400);

    fileFilter({}, { originalname: 'minutes.pdf', mimetype: 'application/pdf' }, (err2, ok) => {
      assert.strictEqual(err2, null);
      assert.strictEqual(ok, true);

      storage.getFilename({}, { originalname: '../../secret/../../evil.PDF' }, (err3, filename) => {
        assert.strictEqual(err3, null);
        assert.match(filename, /^doc-\d+-[a-f0-9]+\.pdf$/);
        assert.ok(!filename.includes('..'));
        assert.ok(!filename.includes('secret'));
        done();
      });
    });
  });
});

// ── Zod Validator Tests ──────────────────────────────────────────────────────

test('createGroupSchema validates name, description, and memberIds', () => {
  const valid = createGroupSchema.parse({
    name: '  Engineering Team  ',
    description: '  Weekly planning  ',
    memberIds: [SAMPLE_UUID_1, SAMPLE_UUID_2],
  });
  assert.strictEqual(valid.name, 'Engineering Team');
  assert.strictEqual(valid.description, 'Weekly planning');
  assert.deepStrictEqual(valid.memberIds, [SAMPLE_UUID_1, SAMPLE_UUID_2]);

  assert.strictEqual(createGroupSchema.safeParse({ name: 'AB' }).success, true);
  assert.strictEqual(createGroupSchema.safeParse({ name: 'AB', description: null }).success, true);
  assert.strictEqual(createGroupSchema.safeParse({ name: 'A' }).success, false);
  assert.strictEqual(createGroupSchema.safeParse({ name: '   ' }).success, false);
  assert.strictEqual(createGroupSchema.safeParse({ name: 'x'.repeat(101) }).success, false);
  assert.strictEqual(
    createGroupSchema.safeParse({ name: 'Team', description: 'x'.repeat(501) }).success,
    false
  );
  assert.strictEqual(
    createGroupSchema.safeParse({ name: 'Team', memberIds: ['not-a-uuid'] }).success,
    false
  );
  assert.strictEqual(
    createGroupSchema.safeParse({
      name: 'Team',
      memberIds: Array.from({ length: 51 }, () => SAMPLE_UUID_1),
    }).success,
    false
  );
});

test('updateGroupSchema allows partial updates and enforces bounds', () => {
  assert.strictEqual(updateGroupSchema.safeParse({}).success, true);
  assert.strictEqual(updateGroupSchema.safeParse({ name: 'Renamed' }).success, true);
  assert.strictEqual(updateGroupSchema.safeParse({ description: null }).success, true);
  assert.strictEqual(updateGroupSchema.safeParse({ name: 'X' }).success, false);
  assert.strictEqual(updateGroupSchema.safeParse({ name: 'X'.repeat(101) }).success, false);
  assert.strictEqual(updateGroupSchema.safeParse({ description: 'X'.repeat(501) }).success, false);
});

test('addMembersSchema validates userIds array', () => {
  assert.strictEqual(addMembersSchema.safeParse({ userIds: [SAMPLE_UUID_1] }).success, true);
  assert.strictEqual(addMembersSchema.safeParse({ userIds: [] }).success, false);
  assert.strictEqual(addMembersSchema.safeParse({ userIds: ['bad'] }).success, false);
  assert.strictEqual(
    addMembersSchema.safeParse({
      userIds: Array.from({ length: 51 }, () => SAMPLE_UUID_1),
    }).success,
    false
  );
});

test('updateMemberRoleSchema allows only owner and member', () => {
  assert.strictEqual(updateMemberRoleSchema.safeParse({ role: 'owner' }).success, true);
  assert.strictEqual(updateMemberRoleSchema.safeParse({ role: 'member' }).success, true);
  assert.strictEqual(updateMemberRoleSchema.safeParse({ role: 'admin' }).success, false);
  assert.strictEqual(updateMemberRoleSchema.safeParse({}).success, false);
});

test('sendMessageSchema enforces max 2000 chars and requires text or documentId', () => {
  const textOnly = sendMessageSchema.parse({ content: '  Hello team  ' });
  assert.strictEqual(textOnly.content, 'Hello team');

  assert.strictEqual(sendMessageSchema.safeParse({ content: 'a'.repeat(2000) }).success, true);
  assert.strictEqual(sendMessageSchema.safeParse({ content: 'a'.repeat(2001) }).success, false);
  assert.strictEqual(sendMessageSchema.safeParse({ content: '' }).success, false);
  assert.strictEqual(sendMessageSchema.safeParse({ content: '   ' }).success, false);
  assert.strictEqual(sendMessageSchema.safeParse({}).success, false);

  const docOnly = sendMessageSchema.parse({ documentId: SAMPLE_UUID_3 });
  assert.strictEqual(docOnly.content, '');
  assert.strictEqual(docOnly.documentId, SAMPLE_UUID_3);

  assert.strictEqual(
    sendMessageSchema.safeParse({ content: '', documentId: SAMPLE_UUID_3 }).success,
    true
  );
  assert.strictEqual(
    sendMessageSchema.safeParse({ content: 'Attachment', documentId: SAMPLE_UUID_3 }).success,
    true
  );
  assert.strictEqual(
    sendMessageSchema.safeParse({ content: 'a'.repeat(2001), documentId: SAMPLE_UUID_3 }).success,
    false
  );
  assert.strictEqual(
    sendMessageSchema.safeParse({ content: 'Hi', documentId: 'not-a-uuid' }).success,
    false
  );
});

// ── Repository Exports & Behavior Tests ──────────────────────────────────────

test('group.repository exports all required methods', () => {
  const expectedMethods = [
    'findUserGroups',
    'findByIdWithDetails',
    'findMembership',
    'createGroup',
    'updateGroup',
    'deleteGroup',
    'addMembers',
    'updateMemberRole',
    'removeMember',
    'getMembers',
    'getMessages',
    'markRead',
    'createMessage',
    'findMessageById',
    'togglePinMessage',
    'deleteMessage',
    'getDocuments',
    'createDocument',
    'findDocumentById',
    'deleteDocument',
    'getGroupBookings',
    'searchActiveUsers',
  ];

  for (const method of expectedMethods) {
    assert.strictEqual(
      typeof groupRepository[method],
      'function',
      `Missing repository method: ${method}`
    );
  }
});

test('group.repository.getMessages returns chronological order with cursor metadata', async () => {
  const repoPath = path.resolve(__dirname, '../src/repositories/group.repository.js');
  const dbPath = path.resolve(__dirname, '../src/config/database.js');
  const originalRepo = require.cache[repoPath];
  const originalDb = require.cache[dbPath];

  let capturedArgs = null;
  const mockPrisma = {
    groupMessage: {
      findMany: async (args) => {
        capturedArgs = args;
        return [
          { id: 'm3', content: 'third' },
          { id: 'm2', content: 'second' },
          { id: 'm1', content: 'first' },
        ];
      },
    },
  };

  try {
    delete require.cache[repoPath];
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: mockPrisma };
    const mockedRepo = require(repoPath);

    const result = await mockedRepo.getMessages(SAMPLE_UUID_1, { cursor: 'm4', limit: 2 });
    assert.strictEqual(capturedArgs.take, 3);
    assert.deepStrictEqual(capturedArgs.cursor, { id: 'm4' });
    assert.strictEqual(capturedArgs.skip, 1);
    assert.strictEqual(result.hasMore, true);
    assert.strictEqual(result.nextCursor, 'm2');
    assert.deepStrictEqual(
      result.messages.map((m) => m.id),
      ['m2', 'm3']
    );
  } finally {
    if (originalRepo) require.cache[repoPath] = originalRepo;
    else delete require.cache[repoPath];
    if (originalDb) require.cache[dbPath] = originalDb;
    else delete require.cache[dbPath];
  }
});

// ── Test Runner ──────────────────────────────────────────────────────────────

async function run() {
  let passed = 0;
  for (const { name, fn } of tests) {
    if (fn.length >= 2) {
      await new Promise((resolve, reject) => {
        try {
          fn(null, (err) => (err ? reject(err) : resolve()));
        } catch (e) {
          reject(e);
        }
      });
    } else {
      await fn();
    }
    passed += 1;
    // eslint-disable-next-line no-console
    console.log(`PASS: ${name}`);
  }
  // eslint-disable-next-line no-console
  console.log(`\nALL ${passed}/${tests.length} TESTS PASSED`);
}

run().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('FAIL:', err);
  process.exit(1);
});
