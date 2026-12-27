const assert = require('assert');
const prisma = require('../src/config/database');
const {
  createBookingSchema,
  queryBookingSchema,
} = require('../src/validators/booking.validator');
const { createRecurringSchema } = require('../src/validators/recurring.validator');
const bookingService = require('../src/services/booking.service');
const bookingRepository = require('../src/repositories/booking.repository');
const recurringService = require('../src/services/recurring.service');
const groupService = require('../src/services/group.service');
const settingsService = require('../src/services/settings.service');
const emailService = require('../src/services/email.service');
const emailTemplates = require('../src/utils/emailTemplates');

const VALID_UUID = '11111111-1111-4111-8111-111111111111';
const NON_EXISTENT_UUID = '99999999-9999-4999-8999-999999999999';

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

async function waitFor(checkFn, { timeoutMs = 4000, intervalMs = 50, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await checkFn();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function parseHourMin(hhmm, fallbackH, fallbackM) {
  if (typeof hhmm !== 'string' || !hhmm.includes(':')) return [fallbackH, fallbackM];
  const [h, m] = hhmm.split(':').map(Number);
  return [Number.isFinite(h) ? h : fallbackH, Number.isFinite(m) ? m : fallbackM];
}

async function findFreeSlot(roomId, dayOffsetStart, startHour, startMin, durationMin) {
  for (let d = dayOffsetStart; d < dayOffsetStart + 20; d += 1) {
    const start = new Date();
    start.setDate(start.getDate() + d);
    start.setHours(startHour, startMin, 0, 0);
    const end = new Date(start.getTime() + durationMin * 60 * 1000);

    const overlaps = await bookingRepository.findOverlapping(roomId, start, end);
    if (overlaps.length === 0) {
      return { start, end };
    }
  }
  throw new Error(`Could not find free slot for room ${roomId}`);
}

function formatDateYMD(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatTimeHM(date) {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

async function run() {
  const createdBookingIds = [];
  const createdRecurringIds = [];
  const createdGroupIds = [];
  let createdRoomId = null;
  let createdOutsiderId = null;

  const origSendNew = emailService.sendNewBookingNotification;
  const origSendApproved = emailService.sendBookingApproved;
  const origSendCancelled = emailService.sendBookingCancelled;
  const origSendGroupInvite = emailService.sendGroupMeetingInvitation;

  const groupEmailCalls = [];

  try {
    // Prevent real outbound emails during tests
    emailService.sendNewBookingNotification = async () => {};
    emailService.sendBookingApproved = async () => {};
    emailService.sendBookingCancelled = async () => {};
    emailService.sendGroupMeetingInvitation = async (bookingArg, recipientArg, groupArg) => {
      groupEmailCalls.push({ bookingArg, recipientArg, groupArg });
    };

    // ── 1. Validator tests: createBookingSchema, createRecurringSchema, queryBookingSchema
    const baseBooking = {
      roomId: VALID_UUID,
      title: 'Weekly Sync',
      startTime: new Date(Date.now() + 86_400_000).toISOString(),
      endTime: new Date(Date.now() + 90_000_000).toISOString(),
    };

    assert.strictEqual(createBookingSchema.safeParse(baseBooking).success, true);
    assert.strictEqual(createBookingSchema.safeParse(baseBooking).data.groupId, undefined);

    const emptyBookingParsed = createBookingSchema.safeParse({ ...baseBooking, groupId: '' });
    assert.strictEqual(emptyBookingParsed.success, true);
    assert.strictEqual(emptyBookingParsed.data.groupId, undefined);

    const nullBookingParsed = createBookingSchema.safeParse({ ...baseBooking, groupId: null });
    assert.strictEqual(nullBookingParsed.success, true);
    assert.strictEqual(nullBookingParsed.data.groupId, null);

    const uuidBookingParsed = createBookingSchema.safeParse({
      ...baseBooking,
      groupId: VALID_UUID,
    });
    assert.strictEqual(uuidBookingParsed.success, true);
    assert.strictEqual(uuidBookingParsed.data.groupId, VALID_UUID);

    assert.strictEqual(
      createBookingSchema.safeParse({ ...baseBooking, groupId: 'not-a-uuid' }).success,
      false
    );

    const baseRecurring = {
      roomId: VALID_UUID,
      title: 'Recurring Sync',
      startDate: '2027-01-10',
      endDate: '2027-01-24',
      startTime: '09:00',
      endTime: '10:00',
      frequency: 'weekly',
    };

    assert.strictEqual(createRecurringSchema.safeParse(baseRecurring).success, true);
    assert.strictEqual(createRecurringSchema.safeParse(baseRecurring).data.groupId, undefined);

    const emptyRecParsed = createRecurringSchema.safeParse({ ...baseRecurring, groupId: '' });
    assert.strictEqual(emptyRecParsed.success, true);
    assert.strictEqual(emptyRecParsed.data.groupId, undefined);

    const nullRecParsed = createRecurringSchema.safeParse({ ...baseRecurring, groupId: null });
    assert.strictEqual(nullRecParsed.success, true);
    assert.strictEqual(nullRecParsed.data.groupId, null);

    const uuidRecParsed = createRecurringSchema.safeParse({
      ...baseRecurring,
      groupId: VALID_UUID,
    });
    assert.strictEqual(uuidRecParsed.success, true);
    assert.strictEqual(uuidRecParsed.data.groupId, VALID_UUID);

    assert.strictEqual(
      createRecurringSchema.safeParse({ ...baseRecurring, groupId: 'invalid-id' }).success,
      false
    );

    assert.strictEqual(queryBookingSchema.safeParse({}).success, true);
    assert.strictEqual(queryBookingSchema.safeParse({ groupId: '' }).data.groupId, undefined);
    assert.strictEqual(queryBookingSchema.safeParse({ groupId: VALID_UUID }).data.groupId, VALID_UUID);
    assert.strictEqual(queryBookingSchema.safeParse({ groupId: 'bad-id' }).success, false);

    // ── 2. Email template & unconfigured email service sanity checks
    const renderedHtml = emailTemplates.groupMeetingInvitation(
      {
        title: 'Sprint <script>alert(1)</script> Planning',
        startTime: new Date('2027-01-10T09:00:00Z'),
        endTime: new Date('2027-01-10T10:00:00Z'),
        room: { name: 'Emerald & Sapphire' },
        user: { fullName: 'Nguyen Van A' },
      },
      { fullName: 'Tran Thi B', email: 'b@example.com' },
      { name: 'Platform <Team>' }
    );
    assert.ok(typeof renderedHtml === 'string' && renderedHtml.length > 100);
    assert.ok(!renderedHtml.includes('<script>'), 'Email template must escape HTML tags');
    assert.ok(renderedHtml.includes('Emerald &amp; Sapphire'));
    assert.ok(renderedHtml.includes('Platform &lt;Team&gt;'));

    // Edge case: missing optional fields does not throw
    const minimalHtml = emailTemplates.groupMeetingInvitation({}, {}, {});
    assert.ok(typeof minimalHtml === 'string' && minimalHtml.length > 100);

    // Missing recipient email returns cleanly without throwing
    await origSendGroupInvite.call(emailService, { title: 'Test' }, {}, { name: 'G' });

    // ── 3. Setup users, room, group, and free slots
    const [user1, user2, admin, existingRoom, sysSettings] = await Promise.all([
      prisma.user.findUnique({ where: { email: 'user1@company.com' } }),
      prisma.user.findUnique({ where: { email: 'user2@company.com' } }),
      prisma.user.findUnique({ where: { email: 'admin@company.com' } }),
      prisma.room.findFirst({ where: { isActive: true, autoApprove: false } }),
      settingsService.getSystemSettings(),
    ]);

    assert.ok(user1, 'Seeded user1@company.com not found');
    assert.ok(user2, 'Seeded user2@company.com not found');
    assert.ok(admin, 'Seeded admin@company.com not found');

    let room = existingRoom;
    if (!room) {
      room = await prisma.room.create({
        data: {
          name: `Task5 Test Room ${Date.now()}`,
          capacity: 8,
          location: 'Floor 1',
          equipment: [],
          isActive: true,
          autoApprove: false,
        },
      });
      createdRoomId = room.id;
    }

    const outsider = await prisma.user.create({
      data: {
        email: `task5-outsider-${Date.now()}@test.local`,
        passwordHash: 'not-used-in-test',
        fullName: 'Task5 Outsider',
        role: 'user',
        isActive: true,
      },
    });
    createdOutsiderId = outsider.id;

    const group = await groupService.createGroup(user1.id, {
      name: `Task5 Booking Group ${Date.now()}`,
      description: 'Integration test group for bookings',
      memberIds: [user2.id],
    });
    createdGroupIds.push(group.id);

    const [workStartH, workStartM] = parseHourMin(sysSettings?.workHourStart, 8, 0);
    const durationMin = Math.max(sysSettings?.minBookingDurationMin || 30, 60);
    const startH = Math.min(workStartH + 1, 16);
    const startM = workStartM;

    const slot1 = await findFreeSlot(room.id, 1, startH, startM, durationMin);
    const slot2 = await findFreeSlot(room.id, 3, startH, startM, durationMin);
    const slotRec = await findFreeSlot(room.id, 6, startH, startM, durationMin);

    // ── 4. Non-member groupId -> 403; non-existent groupId -> 404
    await expectErrorStatus(
      () =>
        bookingService.create(outsider.id, {
          roomId: room.id,
          title: 'Unauthorized Group Meeting',
          startTime: slot1.start.toISOString(),
          endTime: slot1.end.toISOString(),
          groupId: group.id,
        }),
      403,
      'non-member bookingService.create'
    );

    await expectErrorStatus(
      () =>
        bookingService.create(user1.id, {
          roomId: room.id,
          title: 'Missing Group Meeting',
          startTime: slot1.start.toISOString(),
          endTime: slot1.end.toISOString(),
          groupId: NON_EXISTENT_UUID,
        }),
      404,
      'non-existent group bookingService.create'
    );

    // ── 5. Member bookingService.create with groupId
    const groupBooking = await bookingService.create(user1.id, {
      roomId: room.id,
      title: 'Task5 Group Sync',
      startTime: slot1.start.toISOString(),
      endTime: slot1.end.toISOString(),
      groupId: group.id,
    });
    createdBookingIds.push(groupBooking.id);

    assert.strictEqual(groupBooking.groupId, group.id);
    assert.ok(groupBooking.group, 'Expected booking.group relation to be included');
    assert.strictEqual(groupBooking.group.id, group.id);
    assert.strictEqual(groupBooking.group.name, group.name);

    // Wait for fire-and-forget system chat card & group_meeting_created notification
    const systemMsg = await waitFor(
      () =>
        prisma.groupMessage.findFirst({
          where: { groupId: group.id, bookingId: groupBooking.id, type: 'system' },
        }),
      { label: 'system chat message for group booking' }
    );
    assert.ok(systemMsg.content.includes('Task5 Group Sync'));

    const createdNotif = await waitFor(
      () =>
        prisma.notification.findFirst({
          where: {
            userId: user2.id,
            bookingId: groupBooking.id,
            type: 'group_meeting_created',
          },
        }),
      { label: 'group_meeting_created notification for user2' }
    );
    assert.ok(createdNotif);

    await waitFor(() => groupEmailCalls.length >= 1, {
      label: 'sendGroupMeetingInvitation call',
    });
    assert.strictEqual(groupEmailCalls[0].recipientArg.id, user2.id);
    assert.strictEqual(groupEmailCalls[0].groupArg.id, group.id);

    // Repository findAll filter by groupId + group inclusion
    const filteredList = await bookingRepository.findAll({ groupId: group.id, page: 1, limit: 10 });
    assert.strictEqual(filteredList.bookings.length, 1);
    assert.strictEqual(filteredList.bookings[0].id, groupBooking.id);
    assert.strictEqual(filteredList.bookings[0].group?.id, group.id);

    // ── 6. bookingService.getById access control for group member vs outsider
    const memberView = await bookingService.getById(groupBooking.id, {
      id: user2.id,
      role: 'user',
    });
    assert.strictEqual(memberView.id, groupBooking.id);
    assert.strictEqual(memberView.group?.id, group.id);

    await expectErrorStatus(
      () => bookingService.getById(groupBooking.id, { id: outsider.id, role: 'user' }),
      403,
      'outsider bookingService.getById'
    );

    // ── 7. Non-self approve and cancel: booker (user1) and other member (user2) each get exactly 1 notification
    assert.strictEqual(
      groupBooking.status,
      'pending',
      'Expected booking on non-autoApprove room to start in pending status'
    );

    const approved = await bookingService.approve(groupBooking.id, admin.id);
    assert.strictEqual(approved.group?.id, group.id);
    await waitFor(
      async () => {
        const [u1Notif, u2Notif] = await Promise.all([
          prisma.notification.findFirst({
            where: {
              userId: user1.id,
              bookingId: groupBooking.id,
              type: 'booking_approved',
            },
          }),
          prisma.notification.findFirst({
            where: {
              userId: user2.id,
              bookingId: groupBooking.id,
              type: 'booking_approved',
            },
          }),
        ]);
        return u1Notif && u2Notif;
      },
      { label: 'booking_approved notifications for user1 and user2' }
    );
    await new Promise((resolve) => setTimeout(resolve, 250));
    const [u1ApproveCount, u2ApproveCount] = await Promise.all([
      prisma.notification.count({
        where: { userId: user1.id, bookingId: groupBooking.id, type: 'booking_approved' },
      }),
      prisma.notification.count({
        where: { userId: user2.id, bookingId: groupBooking.id, type: 'booking_approved' },
      }),
    ]);
    assert.strictEqual(
      u1ApproveCount,
      1,
      `Expected creator user1 to receive exactly 1 booking_approved notification, got ${u1ApproveCount}`
    );
    assert.strictEqual(
      u2ApproveCount,
      1,
      `Expected group member user2 to receive exactly 1 booking_approved notification, got ${u2ApproveCount}`
    );

    const cancelled = await bookingService.cancel(groupBooking.id, {
      id: admin.id,
      role: 'admin',
    });
    assert.strictEqual(cancelled.status, 'cancelled');
    assert.strictEqual(cancelled.group?.id, group.id);
    await waitFor(
      async () => {
        const [u1Notif, u2Notif] = await Promise.all([
          prisma.notification.findFirst({
            where: {
              userId: user1.id,
              bookingId: groupBooking.id,
              type: 'booking_cancelled',
            },
          }),
          prisma.notification.findFirst({
            where: {
              userId: user2.id,
              bookingId: groupBooking.id,
              type: 'booking_cancelled',
            },
          }),
        ]);
        return u1Notif && u2Notif;
      },
      { label: 'booking_cancelled notifications for user1 and user2' }
    );
    await new Promise((resolve) => setTimeout(resolve, 250));
    const [u1CancelCount, u2CancelCount] = await Promise.all([
      prisma.notification.count({
        where: { userId: user1.id, bookingId: groupBooking.id, type: 'booking_cancelled' },
      }),
      prisma.notification.count({
        where: { userId: user2.id, bookingId: groupBooking.id, type: 'booking_cancelled' },
      }),
    ]);
    assert.strictEqual(
      u1CancelCount,
      1,
      `Expected creator user1 to receive exactly 1 booking_cancelled notification, got ${u1CancelCount}`
    );
    assert.strictEqual(
      u2CancelCount,
      1,
      `Expected group member user2 to receive exactly 1 booking_cancelled notification, got ${u2CancelCount}`
    );

    // ── 8. Backward compatibility: bookingService.create without groupId
    const soloBooking = await bookingService.create(user1.id, {
      roomId: room.id,
      title: 'Task5 Solo Meeting',
      startTime: slot2.start.toISOString(),
      endTime: slot2.end.toISOString(),
    });
    createdBookingIds.push(soloBooking.id);
    assert.strictEqual(soloBooking.groupId, null);
    assert.strictEqual(soloBooking.group, null);

    // ── 9. recurringService.create with non-member groupId -> 403, with member -> persists + notifies
    const recStartDate = formatDateYMD(slotRec.start);
    const recEndDateObj = new Date(slotRec.start);
    recEndDateObj.setDate(recEndDateObj.getDate() + 1);
    const recEndDate = formatDateYMD(recEndDateObj);
    const recStartHM = formatTimeHM(slotRec.start);
    const recEndHM = formatTimeHM(slotRec.end);

    await expectErrorStatus(
      () =>
        recurringService.create(outsider.id, {
          roomId: room.id,
          title: 'Unauthorized Recurring Group',
          startDate: recStartDate,
          endDate: recEndDate,
          startTime: recStartHM,
          endTime: recEndHM,
          frequency: 'daily',
          groupId: group.id,
          confirmedSlots: [
            {
              startTime: slotRec.start.toISOString(),
              endTime: slotRec.end.toISOString(),
            },
          ],
        }),
      403,
      'non-member recurringService.create'
    );

    const recResult = await recurringService.create(user1.id, {
      roomId: room.id,
      title: 'Task5 Recurring Group Sync',
      startDate: recStartDate,
      endDate: recEndDate,
      startTime: recStartHM,
      endTime: recEndHM,
      frequency: 'daily',
      groupId: group.id,
      confirmedSlots: [
        {
          startTime: slotRec.start.toISOString(),
          endTime: slotRec.end.toISOString(),
        },
      ],
    });
    createdRecurringIds.push(recResult.recurring.id);
    for (const b of recResult.bookings) createdBookingIds.push(b.id);

    assert.strictEqual(recResult.recurring.groupId, group.id);
    assert.strictEqual(recResult.bookings.length, 1);
    assert.strictEqual(recResult.bookings[0].groupId, group.id);
    assert.strictEqual(recResult.bookings[0].group?.id, group.id);

    const recSysMsg = await waitFor(
      () =>
        prisma.groupMessage.findFirst({
          where: {
            groupId: group.id,
            bookingId: recResult.bookings[0].id,
            type: 'system',
          },
        }),
      { label: 'system chat message for recurring group booking' }
    );
    assert.ok(recSysMsg.content.includes('Task5 Recurring Group Sync'));

    const cancelRecResult = await recurringService.cancelAll(recResult.recurring.id, {
      id: user1.id,
      role: 'user',
    });
    assert.strictEqual(cancelRecResult.cancelledCount, 1);

    const recCancelNotif = await waitFor(
      () =>
        prisma.notification.findFirst({
          where: {
            userId: user2.id,
            bookingId: recResult.bookings[0].id,
            type: 'booking_cancelled',
          },
        }),
      { label: 'booking_cancelled notification for user2 after recurringService.cancelAll' }
    );
    assert.ok(recCancelNotif);
    assert.ok(recCancelNotif.title.includes('Task5 Recurring Group Sync'));

    console.log('ALL_BOOKING_GROUPS_TESTS_PASSED');
  } finally {
    emailService.sendNewBookingNotification = origSendNew;
    emailService.sendBookingApproved = origSendApproved;
    emailService.sendBookingCancelled = origSendCancelled;
    emailService.sendGroupMeetingInvitation = origSendGroupInvite;

    // Allow any lingering fire-and-forget tasks to settle before cleanup
    await new Promise((resolve) => setTimeout(resolve, 250));

    if (createdBookingIds.length > 0) {
      await prisma.notification
        .deleteMany({ where: { bookingId: { in: createdBookingIds } } })
        .catch(() => {});
      await prisma.groupMessage
        .deleteMany({ where: { bookingId: { in: createdBookingIds } } })
        .catch(() => {});
      await prisma.booking
        .deleteMany({ where: { id: { in: createdBookingIds } } })
        .catch(() => {});
    }
    if (createdRecurringIds.length > 0) {
      await prisma.recurringBooking
        .deleteMany({ where: { id: { in: createdRecurringIds } } })
        .catch(() => {});
    }
    if (createdGroupIds.length > 0) {
      await prisma.notification
        .deleteMany({
          where: {
            type: 'group_added',
            title: { contains: 'Task5 Booking Group' },
          },
        })
        .catch(() => {});
      await prisma.group
        .deleteMany({ where: { id: { in: createdGroupIds } } })
        .catch(() => {});
    }
    if (createdRoomId) {
      await prisma.room
        .delete({ where: { id: createdRoomId } })
        .catch(() => {});
    }
    if (createdOutsiderId) {
      await prisma.notification
        .deleteMany({ where: { userId: createdOutsiderId } })
        .catch(() => {});
      await prisma.user
        .delete({ where: { id: createdOutsiderId } })
        .catch(() => {});
    }

    await prisma.$disconnect();
  }
}

run().catch((err) => {
  console.error('BOOKING_GROUPS_TEST_FAILED:', err);
  process.exit(1);
});
