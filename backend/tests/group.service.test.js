const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const prisma = require('../src/config/database');
const app = require('../src/app');
const groupService = require('../src/services/group.service');
const emailService = require('../src/services/email.service');
const { GROUP_DOCS_DIR } = require('../src/middlewares/upload.middleware');
const { generateAccessToken } = require('../src/utils/jwt');

async function expectErrorStatus(fn, expectedStatus, label) {
  let caught = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `Expected ${label} to throw status ${expectedStatus}, but it resolved`);
  assert.strictEqual(
    caught.statusCode,
    expectedStatus,
    `Expected ${label} to throw ${expectedStatus}, got ${caught.statusCode}: ${caught.message}`
  );
  return caught;
}

function createTempDocFile(content, ext = '.txt') {
  const filename = `test-doc-${Date.now()}-${Math.random().toString(16).slice(2, 10)}${ext}`;
  const fullPath = path.join(GROUP_DOCS_DIR, filename);
  fs.mkdirSync(GROUP_DOCS_DIR, { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
  return { filename, fullPath, size: Buffer.byteLength(content, 'utf8') };
}

function httpRequest(baseUrl, method, urlPath, { token, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const reqHeaders = { ...headers };
    if (token) reqHeaders.Authorization = `Bearer ${token}`;

    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method,
        headers: reqHeaders,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          const text = buffer.toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // Non-JSON response (e.g. file download)
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text,
            buffer,
            json,
          });
        });
      }
    );

    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function buildMultipartForm(fieldName, filename, contentType, content, extraFields = {}) {
  const boundary = `----RoomSyncTestBoundary${Date.now()}`;
  const parts = [];

  for (const [key, value] of Object.entries(extraFields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`
      )
    );
  }

  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`
    )
  );
  parts.push(Buffer.isBuffer(content) ? content : Buffer.from(content));
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));

  return {
    body: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

async function run() {
  const createdGroupIds = [];
  const createdNotificationIds = [];
  const createdBookingIds = [];
  const tempDiskPaths = [];
  let server = null;
  const origSendGroupEmail = emailService.sendGroupMeetingInvitation;

  try {
    const [user1, user2, admin, room] = await Promise.all([
      prisma.user.findUnique({ where: { email: 'user1@company.com' } }),
      prisma.user.findUnique({ where: { email: 'user2@company.com' } }),
      prisma.user.findUnique({ where: { email: 'admin@company.com' } }),
      prisma.room.findFirst({ where: { isActive: true } }),
    ]);

    assert.ok(user1, 'Seeded user1@company.com not found');
    assert.ok(user2, 'Seeded user2@company.com not found');
    assert.ok(admin, 'Seeded admin@company.com not found');

    const startTimeTrack = new Date(Date.now() - 1000);

    // 1. Regular user (user1) creates group -> becomes owner
    const group = await groupService.createGroup(user1.id, {
      name: `Task4 Service Test ${Date.now()}`,
      description: 'Integration test group',
    });
    createdGroupIds.push(group.id);

    assert.strictEqual(group.createdById, user1.id);
    assert.strictEqual(group.members.length, 1);
    assert.strictEqual(group.members[0].userId, user1.id);
    assert.strictEqual(group.members[0].role, 'owner');

    // Invalid UUID -> 400
    await expectErrorStatus(
      () => groupService.getGroupById('not-a-uuid', user1.id),
      400,
      'getGroupById invalid uuid'
    );

    // Create a second group owned by admin for cross-group IDOR checks
    const otherGroup = await groupService.createGroup(admin.id, {
      name: `Task4 Other Group ${Date.now()}`,
    });
    createdGroupIds.push(otherGroup.id);

    const otherDisk = createTempDocFile('secret other group file');
    tempDiskPaths.push(otherDisk.fullPath);
    const otherUpload = await groupService.uploadDocument(
      otherGroup.id,
      admin.id,
      {
        originalname: 'other-secret.txt',
        filename: otherDisk.filename,
        mimetype: 'text/plain',
        size: otherDisk.size,
      },
      { postToChat: true }
    );
    const otherDocId = otherUpload.document.id;
    const otherMsgId = otherUpload.message.id;

    // 2. Non-member (user2) rejected with 403 on read/chat/doc/download/bookings
    await expectErrorStatus(
      () => groupService.getGroupById(group.id, user2.id),
      403,
      'non-member getGroupById'
    );
    await expectErrorStatus(
      () => groupService.getMessages(group.id, user2.id),
      403,
      'non-member getMessages'
    );
    await expectErrorStatus(
      () => groupService.getDocuments(group.id, user2.id),
      403,
      'non-member getDocuments'
    );
    await expectErrorStatus(
      () => groupService.getDocumentForDownload(otherGroup.id, otherDocId, user2),
      403,
      'non-member getDocumentForDownload'
    );
    await expectErrorStatus(
      () => groupService.getGroupBookings(group.id, user2.id),
      403,
      'non-member getGroupBookings'
    );
    await expectErrorStatus(
      () => groupService.sendMessage(group.id, user2.id, { content: 'Unauthorized' }),
      403,
      'non-member sendMessage'
    );
    await expectErrorStatus(
      () => groupService.updateGroup(group.id, user2.id, { name: 'Hacked' }),
      403,
      'non-member updateGroup'
    );
    await expectErrorStatus(
      () => groupService.deleteGroup(group.id, user2),
      403,
      'non-member deleteGroup'
    );
    await expectErrorStatus(
      () => groupService.addMembers(group.id, user2.id, [user2.id]),
      403,
      'non-member addMembers'
    );

    // Search users excludes existing group members when excludeGroupId is given
    const searchBeforeAdd = await groupService.searchUsers('user2@company.com', group.id);
    assert.ok(searchBeforeAdd.some((u) => u.id === user2.id), 'Expected user2 in search results');

    // 3. Owner adds user2 -> group_added notification created
    const addResult = await groupService.addMembers(group.id, user1.id, [user2.id]);
    assert.deepStrictEqual(addResult.addedUserIds, [user2.id]);
    assert.strictEqual(addResult.count, 1);

    const addedNotif = await prisma.notification.findFirst({
      where: {
        userId: user2.id,
        type: 'group_added',
        createdAt: { gte: startTimeTrack },
      },
      orderBy: { createdAt: 'desc' },
    });
    assert.ok(addedNotif, 'Expected group_added notification for user2');
    createdNotificationIds.push(addedNotif.id);

    const searchAfterAdd = await groupService.searchUsers('user2@company.com', group.id);
    assert.ok(!searchAfterAdd.some((u) => u.id === user2.id), 'Expected user2 excluded after join');

    // getGroupById includes onlineUserIds array
    const details = await groupService.getGroupById(group.id, user2.id);
    assert.ok(Array.isArray(details.onlineUserIds), 'Expected onlineUserIds array');
    assert.strictEqual(details.currentUserRole, 'member');

    // Non-owner cannot demote or remove owner
    await expectErrorStatus(
      () => groupService.removeMember(group.id, user2.id, user1.id),
      403,
      'member removing owner'
    );
    await expectErrorStatus(
      () => groupService.updateMemberRole(group.id, user2.id, user1.id, 'member'),
      403,
      'member changing role'
    );
    // Sole owner cannot demote self
    await expectErrorStatus(
      () => groupService.updateMemberRole(group.id, user1.id, user1.id, 'member'),
      400,
      'sole owner demoting self'
    );

    // Upload document as user2 with Latin-1 mojibake UTF-8 filename
    const utf8Name = 'báo-cáo-họp.txt';
    const latin1Mojibake = Buffer.from(utf8Name, 'utf8').toString('latin1');
    const docFile = createTempDocFile('Hello meeting group document!');
    tempDiskPaths.push(docFile.fullPath);

    const uploadResult = await groupService.uploadDocument(
      group.id,
      user2.id,
      {
        originalname: latin1Mojibake,
        filename: docFile.filename,
        mimetype: 'text/plain',
        size: docFile.size,
      },
      { postToChat: true }
    );
    assert.strictEqual(uploadResult.document.originalName, utf8Name);
    assert.strictEqual(uploadResult.document.storedName, undefined, 'storedName must be stripped');
    assert.strictEqual(uploadResult.message.type, 'file');
    assert.strictEqual(
      uploadResult.message.document.storedName,
      undefined,
      'message.document.storedName must be stripped'
    );

    const listedDocs = await groupService.getDocuments(group.id, user2.id);
    assert.strictEqual(listedDocs.length, 1);
    assert.strictEqual(listedDocs[0].storedName, undefined);

    // Regression: pinned file message + empty updateGroup MUST NOT leak storedName
    const pinnedFileMsg = await groupService.togglePinMessage(
      group.id,
      user2.id,
      uploadResult.message.id
    );
    assert.strictEqual(pinnedFileMsg.isPinned, true);
    assert.strictEqual(pinnedFileMsg.document.storedName, undefined);

    const emptyUpdateResult = await groupService.updateGroup(group.id, user1.id, {});
    assert.ok(Array.isArray(emptyUpdateResult.pinnedMessages));
    assert.strictEqual(emptyUpdateResult.pinnedMessages.length, 1);
    assert.strictEqual(
      emptyUpdateResult.pinnedMessages[0].document.storedName,
      undefined,
      'Empty updateGroup must strip storedName from pinnedMessages[].document'
    );
    assert.strictEqual(
      JSON.stringify(emptyUpdateResult).includes(docFile.filename),
      false,
      'Empty updateGroup response JSON must not leak stored disk filename'
    );
    assert.ok(Array.isArray(emptyUpdateResult.onlineUserIds));
    await groupService.togglePinMessage(group.id, user2.id, uploadResult.message.id);

    // Upload cleanup on error (invalid groupId)
    const orphanFile = createTempDocFile('orphan content');
    tempDiskPaths.push(orphanFile.fullPath);
    await expectErrorStatus(
      () =>
        groupService.uploadDocument(
          'bad-uuid',
          user2.id,
          {
            originalname: 'orphan.txt',
            filename: orphanFile.filename,
            mimetype: 'text/plain',
            size: orphanFile.size,
          },
          { postToChat: true }
        ),
      400,
      'uploadDocument invalid groupId'
    );
    assert.strictEqual(
      fs.existsSync(orphanFile.fullPath),
      false,
      'Orphan file must be deleted on upload error'
    );

    // System admin can download group document even when not a member
    const adminDownload = await groupService.getDocumentForDownload(
      group.id,
      uploadResult.document.id,
      admin
    );
    assert.strictEqual(adminDownload.filePath, path.resolve(docFile.fullPath));
    assert.strictEqual(adminDownload.originalName, utf8Name);

    // Cross-group IDOR checks
    await expectErrorStatus(
      () => groupService.getDocumentForDownload(group.id, otherDocId, user2),
      404,
      'cross-group getDocumentForDownload'
    );
    await expectErrorStatus(
      () => groupService.sendMessage(group.id, user2.id, { documentId: otherDocId }),
      404,
      'cross-group sendMessage documentId'
    );
    await expectErrorStatus(
      () => groupService.togglePinMessage(group.id, user2.id, otherMsgId),
      404,
      'cross-group togglePinMessage'
    );
    await expectErrorStatus(
      () => groupService.deleteMessage(group.id, user2.id, otherMsgId),
      404,
      'cross-group deleteMessage'
    );

    // user2 sends text message and toggles pin
    const msg1 = await groupService.sendMessage(group.id, user2.id, {
      content: 'First agenda note from user2',
    });
    assert.strictEqual(msg1.type, 'text');
    assert.strictEqual(msg1.isPinned, false);

    const pinned = await groupService.togglePinMessage(group.id, user2.id, msg1.id);
    assert.strictEqual(pinned.isPinned, true);

    // markRead only runs when cursor is NOT provided
    await expectErrorStatus(
      () => groupService.getMessages(group.id, user2.id, { cursor: 'invalid-cursor' }),
      400,
      'getMessages invalid cursor'
    );

    const initialLoad = await groupService.getMessages(group.id, user2.id, { limit: 1 });
    assert.strictEqual(initialLoad.messages.length, 1);
    assert.strictEqual(initialLoad.hasMore, true);
    assert.ok(initialLoad.nextCursor, 'Expected nextCursor for pagination');

    const memberAfterInitial = await prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId: group.id, userId: user2.id } },
    });

    await new Promise((resolve) => setTimeout(resolve, 40));

    const olderLoad = await groupService.getMessages(group.id, user2.id, {
      cursor: initialLoad.nextCursor,
      limit: 1,
    });
    assert.strictEqual(olderLoad.messages.length, 1);

    const memberAfterCursor = await prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId: group.id, userId: user2.id } },
    });
    assert.strictEqual(
      memberAfterCursor.lastReadAt.getTime(),
      memberAfterInitial.lastReadAt.getTime(),
      'lastReadAt must NOT change when paging older messages with cursor'
    );

    // 4. notifyGroupBookingEvent (created, approved, cancelled) + email hook
    const emailCalls = [];
    emailService.sendGroupMeetingInvitation = async (bookingArg, recipientArg, groupArg) => {
      emailCalls.push({ bookingArg, recipientArg, groupArg });
    };

    let bookingForTest = {
      id: null,
      title: 'Sprint Planning Test',
      startTime: new Date(Date.now() + 3600_000),
      endTime: new Date(Date.now() + 7200_000),
      room: { name: room?.name || 'Emerald' },
      user: { fullName: user1.fullName },
    };

    if (room) {
      const dbBooking = await prisma.booking.create({
        data: {
          roomId: room.id,
          userId: user1.id,
          groupId: group.id,
          title: 'Sprint Planning Test',
          startTime: bookingForTest.startTime,
          endTime: bookingForTest.endTime,
          status: 'pending',
        },
        include: {
          room: true,
          user: { select: { id: true, fullName: true, email: true } },
        },
      });
      createdBookingIds.push(dbBooking.id);
      bookingForTest = dbBooking;
    }

    const sysMsg = await groupService.notifyGroupBookingEvent(
      group.id,
      user1.id,
      bookingForTest,
      'created'
    );
    assert.ok(sysMsg, 'Expected system chat message on created event');
    assert.strictEqual(sysMsg.type, 'system');
    assert.strictEqual(sysMsg.bookingId, bookingForTest.id);
    assert.ok(sysMsg.content.includes('Sprint Planning Test'));
    assert.strictEqual(emailCalls.length, 1, 'Expected email hook called for user2');
    assert.strictEqual(emailCalls[0].recipientArg.id, user2.id);

    const meetingNotif = await prisma.notification.findFirst({
      where: {
        userId: user2.id,
        type: 'group_meeting_created',
        createdAt: { gte: startTimeTrack },
      },
      orderBy: { createdAt: 'desc' },
    });
    assert.ok(meetingNotif, 'Expected group_meeting_created notification for user2');
    createdNotificationIds.push(meetingNotif.id);

    await groupService.notifyGroupBookingEvent(group.id, user1.id, bookingForTest, 'approved');
    await groupService.notifyGroupBookingEvent(group.id, user1.id, bookingForTest, 'cancelled');

    const statusNotifs = await prisma.notification.findMany({
      where: {
        userId: user2.id,
        type: { in: ['booking_approved', 'booking_cancelled'] },
        createdAt: { gte: startTimeTrack },
      },
    });
    for (const n of statusNotifs) createdNotificationIds.push(n.id);
    assert.ok(
      statusNotifs.some((n) => n.type === 'booking_approved'),
      'Expected booking_approved notification'
    );
    assert.ok(
      statusNotifs.some((n) => n.type === 'booking_cancelled'),
      'Expected booking_cancelled notification'
    );

    if (room) {
      const bookings = await groupService.getGroupBookings(group.id, user2.id);
      assert.strictEqual(bookings.length, 1);
      assert.strictEqual(bookings[0].id, bookingForTest.id);
    }

    // 5. HTTP route smoke tests (route order, auth, upload guard, download headers)
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;
    const user2Token = generateAccessToken({ id: user2.id, email: user2.email, role: user2.role });

    // Unauthenticated rejected with 401
    const unauthRes = await httpRequest(baseUrl, 'GET', '/api/groups');
    assert.strictEqual(unauthRes.status, 401);

    // /users/search route is NOT captured by /:id
    const searchRes = await httpRequest(baseUrl, 'GET', '/api/groups/users/search?q=user1', {
      token: user2Token,
    });
    assert.strictEqual(searchRes.status, 200, `Expected 200 on /users/search, got ${searchRes.status}`);
    assert.ok(Array.isArray(searchRes.json?.data));

    // Non-member upload rejected with 403 BEFORE Multer writes any file
    const docsBefore = new Set(fs.readdirSync(GROUP_DOCS_DIR));
    const blockedForm = buildMultipartForm('file', 'sneaky.txt', 'text/plain', 'nope');
    const blockedUploadRes = await httpRequest(
      baseUrl,
      'POST',
      `/api/groups/${otherGroup.id}/documents`,
      {
        token: user2Token,
        headers: { 'Content-Type': blockedForm.contentType },
        body: blockedForm.body,
      }
    );
    assert.strictEqual(blockedUploadRes.status, 403);
    const docsAfter = fs.readdirSync(GROUP_DOCS_DIR);
    assert.strictEqual(
      docsAfter.filter((f) => !docsBefore.has(f)).length,
      0,
      'No file should be written to disk for non-member upload'
    );

    // Member upload with disallowed extension rejected with 400
    const badExtForm = buildMultipartForm('file', 'malware.exe', 'application/octet-stream', 'MZ');
    const badExtRes = await httpRequest(baseUrl, 'POST', `/api/groups/${group.id}/documents`, {
      token: user2Token,
      headers: { 'Content-Type': badExtForm.contentType },
      body: badExtForm.body,
    });
    assert.strictEqual(badExtRes.status, 400);

    // Authenticated download returns attachment header + nosniff
    const dlRes = await httpRequest(
      baseUrl,
      'GET',
      `/api/groups/${group.id}/documents/${uploadResult.document.id}/download`,
      { token: user2Token }
    );
    assert.strictEqual(dlRes.status, 200);
    assert.strictEqual(dlRes.headers['x-content-type-options'], 'nosniff');
    assert.ok(
      String(dlRes.headers['content-disposition'] || '').startsWith('attachment'),
      `Expected attachment Content-Disposition, got ${dlRes.headers['content-disposition']}`
    );
    assert.strictEqual(dlRes.text, 'Hello meeting group document!');

    // Clean up test booking before deleting group
    if (createdBookingIds.length > 0) {
      await prisma.notification.deleteMany({
        where: { bookingId: { in: createdBookingIds } },
      });
      await prisma.booking.deleteMany({
        where: { id: { in: createdBookingIds } },
      });
      createdBookingIds.length = 0;
    }

    // 6. Concurrent transactional owner demotion (FOR UPDATE row lock prevents zero-owner group)
    // 6a. Mutual demotion: loser sees fresh caller role='member' and fails with 403
    await groupService.updateMemberRole(group.id, user1.id, user2.id, 'owner');
    const mutualDemoteResults = await Promise.allSettled([
      groupService.updateMemberRole(group.id, user1.id, user2.id, 'member'),
      groupService.updateMemberRole(group.id, user2.id, user1.id, 'member'),
    ]);
    assert.strictEqual(mutualDemoteResults.filter((r) => r.status === 'fulfilled').length, 1);
    assert.strictEqual(mutualDemoteResults.filter((r) => r.status === 'rejected').length, 1);
    assert.strictEqual(
      mutualDemoteResults.find((r) => r.status === 'rejected').reason?.statusCode,
      403
    );

    const membersAfterMutual = await prisma.groupMember.findMany({
      where: { groupId: group.id },
    });
    assert.strictEqual(membersAfterMutual.filter((m) => m.role === 'owner').length, 1);

    // 6b. Simultaneous self-demotion: loser sees ownerCount === 1 and fails with 400
    const soleOwnerNow = membersAfterMutual.find((m) => m.role === 'owner');
    const otherMemberNow = membersAfterMutual.find((m) => m.role !== 'owner');
    await groupService.updateMemberRole(
      group.id,
      soleOwnerNow.userId,
      otherMemberNow.userId,
      'owner'
    );
    const selfDemoteResults = await Promise.allSettled([
      groupService.updateMemberRole(group.id, user1.id, user1.id, 'member'),
      groupService.updateMemberRole(group.id, user2.id, user2.id, 'member'),
    ]);
    assert.strictEqual(selfDemoteResults.filter((r) => r.status === 'fulfilled').length, 1);
    assert.strictEqual(selfDemoteResults.filter((r) => r.status === 'rejected').length, 1);
    assert.strictEqual(
      selfDemoteResults.find((r) => r.status === 'rejected').reason?.statusCode,
      400
    );

    const membersAfterDemoteRace = await prisma.groupMember.findMany({
      where: { groupId: group.id },
    });
    assert.strictEqual(
      membersAfterDemoteRace.filter((m) => m.role === 'owner').length,
      1,
      'Group must retain exactly 1 owner after concurrent demotion races'
    );

    // 7. Sole owner leaves -> remaining member auto-promoted to owner;
    //    last member leaves -> group deleted cleanly + disk file unlinked.
    assert.strictEqual(fs.existsSync(docFile.fullPath), true);
    const currentOwner = membersAfterDemoteRace.find((m) => m.role === 'owner');
    const currentMember = membersAfterDemoteRace.find((m) => m.role !== 'owner');
    const leaveOwnerResult = await groupService.removeMember(
      group.id,
      currentOwner.userId,
      currentOwner.userId
    );
    assert.strictEqual(leaveOwnerResult.deleted, false);
    assert.strictEqual(leaveOwnerResult.promotedUserId, currentMember.userId);

    const promotedMembership = await prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId: group.id, userId: currentMember.userId } },
    });
    assert.strictEqual(promotedMembership?.role, 'owner', 'Expected remaining member auto-promoted to owner');

    // Last member leaves -> group deleted cleanly + disk file unlinked
    const leaveLastResult = await groupService.removeMember(
      group.id,
      currentMember.userId,
      currentMember.userId
    );
    assert.strictEqual(leaveLastResult.deleted, true);

    const deletedGroup = await prisma.group.findUnique({ where: { id: group.id } });
    assert.strictEqual(deletedGroup, null, 'Expected group deleted after last member left');
    assert.strictEqual(
      fs.existsSync(docFile.fullPath),
      false,
      'Expected stored document file unlinked on group deletion'
    );

    // 8. Concurrent simultaneous last-member leaves (FOR UPDATE serializes cleanly, no orphans)
    const raceGroup = await groupService.createGroup(user1.id, {
      name: `Task4 Concurrent Leave ${Date.now()}`,
    });
    createdGroupIds.push(raceGroup.id);
    await groupService.addMembers(raceGroup.id, user1.id, [user2.id]);
    const raceDisk = createTempDocFile('concurrent leave cleanup');
    tempDiskPaths.push(raceDisk.fullPath);
    await groupService.uploadDocument(
      raceGroup.id,
      user1.id,
      {
        originalname: 'race.txt',
        filename: raceDisk.filename,
        mimetype: 'text/plain',
        size: raceDisk.size,
      },
      { postToChat: false }
    );

    const leaveRaceResults = await Promise.all([
      groupService.removeMember(raceGroup.id, user1.id, user1.id),
      groupService.removeMember(raceGroup.id, user2.id, user2.id),
    ]);
    const deletedCount = leaveRaceResults.filter((r) => r.deleted === true).length;
    assert.strictEqual(deletedCount, 1, 'Exactly one concurrent last-member leave must delete the group');
    assert.strictEqual(
      await prisma.group.findUnique({ where: { id: raceGroup.id } }),
      null,
      'Race group must be deleted cleanly'
    );
    assert.strictEqual(fs.existsSync(raceDisk.fullPath), false, 'Race group doc file must be unlinked');

    // Admin deletes otherGroup -> cleans up otherDisk too
    const adminDelete = await groupService.deleteGroup(otherGroup.id, admin);
    assert.strictEqual(adminDelete.deleted, true);
    assert.strictEqual(
      fs.existsSync(otherDisk.fullPath),
      false,
      'Expected stored document file unlinked on admin deleteGroup'
    );

    createdGroupIds.length = 0;
    console.log('ALL_GROUP_SERVICE_TESTS_PASSED');
  } finally {
    emailService.sendGroupMeetingInvitation = origSendGroupEmail;

    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (createdNotificationIds.length > 0) {
      await prisma.notification
        .deleteMany({ where: { id: { in: createdNotificationIds } } })
        .catch(() => {});
    }
    if (createdBookingIds.length > 0) {
      await prisma.notification
        .deleteMany({ where: { bookingId: { in: createdBookingIds } } })
        .catch(() => {});
      await prisma.booking
        .deleteMany({ where: { id: { in: createdBookingIds } } })
        .catch(() => {});
    }
    if (createdGroupIds.length > 0) {
      await prisma.group
        .deleteMany({ where: { id: { in: createdGroupIds } } })
        .catch(() => {});
    }
    for (const p of tempDiskPaths) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // Ignore cleanup errors
      }
    }
    await prisma.$disconnect();
  }
}

run().catch((err) => {
  console.error('GROUP_SERVICE_TEST_FAILED:', err);
  process.exit(1);
});
