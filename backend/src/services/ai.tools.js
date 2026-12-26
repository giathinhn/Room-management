/**
 * ai.tools.js — Function Calling Tool Declarations & Executors for RoomSync AI Agent
 *
 * Each tool queries or mutates live system state through Prisma / existing services,
 * returns compact JSON for Gemini to reason over, and populates `uiPayload` with
 * structured card data for the frontend ChatWidget.
 */

const { z } = require('zod');
const prisma = require('../config/database');
const bookingService = require('./booking.service');
const settingsService = require('./settings.service');
const dashboardService = require('./dashboard.service');
const templateService = require('./template.service');
const { sanitizeDbText, auditLog } = require('../utils/ai.security');

const VN_TZ = 'Asia/Ho_Chi_Minh';
const VN_OFFSET = '+07:00';
const MAX_MUTATIONS_PER_TURN = 1;

const MUTATING_TOOLS = new Set([
  'cancel_booking',
  'check_in_booking',
  'approve_booking',
  'reject_booking',
]);

// ─── Strict Argument Schemas (Zod) ───────────────────────────────────────────

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Định dạng ngày phải là YYYY-MM-DD');
const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Định dạng giờ phải là HH:mm');
const uuidSchema = z.string().uuid('ID không đúng định dạng UUID');
const shortText = (max = 150) => z.string().trim().min(1).max(max);

const TOOL_ARG_SCHEMAS = {
  search_available_rooms: z.object({
    date: dateSchema,
    startTime: timeSchema,
    endTime: timeSchema.optional(),
    durationMinutes: z.coerce.number().int().min(15).max(1440).optional(),
    capacity: z.coerce.number().int().min(1).max(1000).optional(),
    equipment: z.array(shortText(60)).max(10).optional(),
    location: shortText(100).optional(),
    favoritesOnly: z.boolean().optional(),
  }),
  check_room_availability: z.object({
    roomId: uuidSchema.optional(),
    roomName: shortText(100).optional(),
    date: dateSchema,
    startTime: timeSchema.optional(),
    endTime: timeSchema.optional(),
  }),
  get_room_details: z.object({
    roomName: shortText(100).optional(),
  }),
  propose_booking: z.object({
    roomId: uuidSchema.optional(),
    roomName: shortText(100).optional(),
    date: dateSchema,
    startTime: timeSchema,
    endTime: timeSchema.optional(),
    durationMinutes: z.coerce.number().int().min(15).max(1440).optional(),
    title: shortText(200).optional(),
  }),
  list_my_bookings: z.object({
    date: dateSchema.optional(),
    startDate: dateSchema.optional(),
    endDate: dateSchema.optional(),
    status: z.enum(['pending', 'approved', 'rejected', 'cancelled']).optional(),
  }),
  cancel_booking: z.object({
    bookingId: uuidSchema.optional(),
    bookingTitle: shortText(200).optional(),
  }),
  check_in_booking: z.object({
    bookingId: uuidSchema.optional(),
    bookingTitle: shortText(200).optional(),
  }),
  list_my_templates: z.object({}),
  list_favorite_rooms: z.object({}),
  list_pending_bookings: z.object({
    limit: z.coerce.number().int().min(1).max(20).optional(),
  }),
  approve_booking: z.object({
    bookingId: uuidSchema.optional(),
    bookingTitle: shortText(200).optional(),
  }),
  reject_booking: z.object({
    bookingId: uuidSchema.optional(),
    bookingTitle: shortText(200).optional(),
    reason: shortText(300),
  }),
  get_room_analytics: z.object({
    startDate: dateSchema.optional(),
    endDate: dateSchema.optional(),
  }),
};

// ─── Time Helpers (Explicit UTC+7) ───────────────────────────────────────────

function parseVnDateTime(dateStr, timeStr) {
  if (!dateStr || !timeStr) return null;
  const normalizedTime = timeStr.length === 5 ? `${timeStr}:00` : timeStr;
  const d = new Date(`${dateStr}T${normalizedTime}${VN_OFFSET}`);
  return isNaN(d.getTime()) ? null : d;
}

function toMinutes(timeStr) {
  const [h, m] = timeStr.split(':').map(Number);
  return h * 60 + m;
}

function fromMinutes(totalMin) {
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function addMinutesWithinHours(timeStr, deltaMin, workStartStr, workEndStr) {
  const startMin = toMinutes(workStartStr || '07:00');
  const endMin = toMinutes(workEndStr || '22:00');
  const total = toMinutes(timeStr) + deltaMin;
  if (total < startMin || total > endMin) return null;
  return fromMinutes(total);
}

function resolveEndTime(startTime, endTime, durationMinutes) {
  if (endTime) return endTime;
  const mins = Number(durationMinutes) || 60;
  const total = toMinutes(startTime) + mins;
  if (total > 23 * 60 + 59) return '23:59';
  return fromMinutes(total);
}

function formatVnDate(date) {
  return new Date(date).toLocaleDateString('en-CA', { timeZone: VN_TZ });
}

function formatVnTime(date) {
  return new Date(date).toLocaleTimeString('en-GB', {
    timeZone: VN_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatTimeOnlyField(dateVal) {
  // Prisma @db.Time stores time in UTC 1970-01-01
  const d = new Date(dateVal);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

async function resolveRoom(roomId, roomName) {
  if (roomId) {
    const r = await prisma.room.findUnique({ where: { id: roomId } });
    if (r) return r;
  }
  if (roomName) {
    // Exact case-insensitive match first
    let r = await prisma.room.findFirst({
      where: { name: { equals: roomName, mode: 'insensitive' }, isActive: true },
    });
    if (r) return r;
    // Partial contains match fallback
    r = await prisma.room.findFirst({
      where: { name: { contains: roomName, mode: 'insensitive' }, isActive: true },
    });
    if (r) return r;
  }
  return null;
}

// ─── Tool Declarations (Gemini Function Calling Schema) ──────────────────────

const BASE_TOOLS = [
  {
    name: 'search_available_rooms',
    description:
      'Tìm các phòng họp còn trống theo ngày, khung giờ, số người, thiết bị, vị trí hoặc phòng yêu thích. Tự động gợi ý khung giờ thay thế nếu không có phòng trống.',
    parameters: {
      type: 'OBJECT',
      properties: {
        date: {
          type: 'STRING',
          description: 'Ngày cần tìm, định dạng YYYY-MM-DD (ví dụ: 2026-12-27)',
        },
        startTime: {
          type: 'STRING',
          description: 'Giờ bắt đầu, định dạng HH:mm (ví dụ: 09:00, 14:30)',
        },
        endTime: {
          type: 'STRING',
          description: 'Giờ kết thúc, định dạng HH:mm. Nếu không cung cấp, dùng durationMinutes hoặc mặc định +60 phút.',
        },
        durationMinutes: {
          type: 'INTEGER',
          description: 'Thời lượng cuộc họp tính bằng phút (ví dụ: 30, 60, 90, 120)',
        },
        capacity: {
          type: 'INTEGER',
          description: 'Số người tham dự tối thiểu',
        },
        equipment: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Danh sách thiết bị cần có (khớp gần đúng)',
        },
        location: {
          type: 'STRING',
          description: 'Vị trí/tầng/tòa nhà ưu tiên',
        },
        favoritesOnly: {
          type: 'BOOLEAN',
          description: 'Chỉ tìm trong danh sách phòng yêu thích của người dùng',
        },
      },
      required: ['date', 'startTime'],
    },
  },
  {
    name: 'check_room_availability',
    description:
      'Kiểm tra lịch trống hoặc lịch đã đặt của một phòng họp cụ thể trong một ngày hoặc một khung giờ cụ thể.',
    parameters: {
      type: 'OBJECT',
      properties: {
        roomId: { type: 'STRING', description: 'UUID của phòng (nếu biết)' },
        roomName: { type: 'STRING', description: 'Tên phòng (ví dụ: Pearl, Emerald, Diamond)' },
        date: { type: 'STRING', description: 'Ngày cần kiểm tra, định dạng YYYY-MM-DD' },
        startTime: { type: 'STRING', description: 'Giờ bắt đầu HH:mm (tùy chọn; bỏ trống để xem cả ngày)' },
        endTime: { type: 'STRING', description: 'Giờ kết thúc HH:mm (tùy chọn)' },
      },
      required: ['date'],
    },
  },
  {
    name: 'get_room_details',
    description:
      'Xem thông tin chi tiết của một phòng họp (sức chứa, vị trí, thiết bị, duyệt tự động) hoặc liệt kê toàn bộ phòng đang hoạt động.',
    parameters: {
      type: 'OBJECT',
      properties: {
        roomName: {
          type: 'STRING',
          description: 'Tên phòng cần xem (bỏ trống để lấy danh sách tất cả phòng)',
        },
      },
    },
  },
  {
    name: 'propose_booking',
    description:
      'Kiểm tra hợp lệ quy tắc hệ thống + trùng lịch và tạo thẻ đề xuất đặt phòng để người dùng bấm xác nhận. Luôn dùng tool này thay vì tự ý tạo booking.',
    parameters: {
      type: 'OBJECT',
      properties: {
        roomId: { type: 'STRING', description: 'UUID của phòng họp' },
        roomName: { type: 'STRING', description: 'Tên phòng họp (nếu chưa có roomId)' },
        date: { type: 'STRING', description: 'Ngày đặt phòng YYYY-MM-DD' },
        startTime: { type: 'STRING', description: 'Giờ bắt đầu HH:mm' },
        endTime: { type: 'STRING', description: 'Giờ kết thúc HH:mm (mặc định +60 phút nếu không có)' },
        durationMinutes: { type: 'INTEGER', description: 'Thời lượng bằng phút nếu không có endTime' },
        title: { type: 'STRING', description: 'Tiêu đề cuộc họp (tự đặt ngắn gọn nếu người dùng không nêu)' },
      },
      required: ['date', 'startTime'],
    },
  },
  {
    name: 'list_my_bookings',
    description: 'Xem danh sách lịch đặt phòng của người dùng hiện tại.',
    parameters: {
      type: 'OBJECT',
      properties: {
        date: { type: 'STRING', description: 'Lọc theo một ngày cụ thể YYYY-MM-DD' },
        startDate: { type: 'STRING', description: 'Từ ngày YYYY-MM-DD (dùng cho khoảng ngày như tuần này)' },
        endDate: { type: 'STRING', description: 'Đến ngày YYYY-MM-DD' },
        status: {
          type: 'STRING',
          enum: ['pending', 'approved', 'rejected', 'cancelled'],
          description: 'Lọc theo trạng thái booking',
        },
      },
    },
  },
  {
    name: 'cancel_booking',
    description: 'Hủy một lịch đặt phòng của người dùng theo ID hoặc tiêu đề.',
    parameters: {
      type: 'OBJECT',
      properties: {
        bookingId: { type: 'STRING', description: 'UUID của booking cần hủy' },
        bookingTitle: { type: 'STRING', description: 'Tiêu đề (hoặc một phần tiêu đề) của booking cần hủy' },
      },
    },
  },
  {
    name: 'check_in_booking',
    description:
      'Thực hiện check-in cho một cuộc họp đã được duyệt sắp diễn ra (trong khung thời gian cho phép check-in).',
    parameters: {
      type: 'OBJECT',
      properties: {
        bookingId: { type: 'STRING', description: 'UUID của booking cần check-in' },
        bookingTitle: { type: 'STRING', description: 'Tiêu đề booking cần check-in (nếu không có ID)' },
      },
    },
  },
  {
    name: 'list_my_templates',
    description: 'Liệt kê các mẫu đặt phòng (Booking Templates) đã lưu của người dùng.',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
  {
    name: 'list_favorite_rooms',
    description: 'Liệt kê danh sách phòng họp yêu thích của người dùng.',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
];

const APPROVER_ADMIN_TOOLS = [
  {
    name: 'list_pending_bookings',
    description:
      'Liệt kê các yêu cầu đặt phòng đang ở trạng thái chờ duyệt (dành cho Approver/Admin).',
    parameters: {
      type: 'OBJECT',
      properties: {
        limit: { type: 'INTEGER', description: 'Số lượng tối đa cần lấy (mặc định 10)' },
      },
    },
  },
  {
    name: 'approve_booking',
    description: 'Duyệt một yêu cầu đặt phòng đang chờ duyệt (dành cho Approver/Admin).',
    parameters: {
      type: 'OBJECT',
      properties: {
        bookingId: { type: 'STRING', description: 'UUID của booking cần duyệt' },
        bookingTitle: { type: 'STRING', description: 'Tiêu đề booking cần duyệt (nếu không có ID)' },
      },
    },
  },
  {
    name: 'reject_booking',
    description: 'Từ chối một yêu cầu đặt phòng đang chờ duyệt kèm lý do (dành cho Approver/Admin).',
    parameters: {
      type: 'OBJECT',
      properties: {
        bookingId: { type: 'STRING', description: 'UUID của booking cần từ chối' },
        bookingTitle: { type: 'STRING', description: 'Tiêu đề booking cần từ chối (nếu không có ID)' },
        reason: { type: 'STRING', description: 'Lý do từ chối' },
      },
      required: ['reason'],
    },
  },
  {
    name: 'get_room_analytics',
    description:
      'Xem thống kê tổng quan đặt phòng và tần suất sử dụng phòng trong một khoảng thời gian (dành cho Approver/Admin).',
    parameters: {
      type: 'OBJECT',
      properties: {
        startDate: { type: 'STRING', description: 'Từ ngày YYYY-MM-DD (mặc định 7 ngày trước)' },
        endDate: { type: 'STRING', description: 'Đến ngày YYYY-MM-DD (mặc định hôm nay)' },
      },
    },
  },
];

function getToolsForRole(userRole) {
  if (userRole === 'admin' || userRole === 'approver') {
    return [...BASE_TOOLS, ...APPROVER_ADMIN_TOOLS];
  }
  return BASE_TOOLS;
}

// ─── Tool Executors ──────────────────────────────────────────────────────────

function createToolExecutor({ userId, userRole, uiPayload }) {
  const allowedTools = new Set(getToolsForRole(userRole).map((t) => t.name));
  let mutationCount = 0;

  return async function executeTool(name, rawArgs = {}) {
    // 1. Hard RBAC & allowlist boundary check
    if (!allowedTools.has(name)) {
      auditLog('TOOL_UNAUTHORIZED', { userId, userRole, tool: name });
      return { error: 'Bạn không có quyền thực thi hành động này.' };
    }

    // 2. Cap mutating actions per user turn to prevent bulk-action prompt injection
    if (MUTATING_TOOLS.has(name)) {
      if (mutationCount >= MAX_MUTATIONS_PER_TURN) {
        auditLog('TOOL_MUTATION_LIMIT_EXCEEDED', { userId, userRole, tool: name });
        return {
          error:
            'Vì lý do bảo mật, trợ lý chỉ thực hiện tối đa 1 thao tác thay đổi dữ liệu (hủy/duyệt/từ chối/check-in) trong mỗi lượt tin nhắn. Vui lòng xác nhận tiếp ở lượt sau.',
        };
      }
      mutationCount += 1;
    }

    // 3. Strict Zod schema validation on tool arguments
    const schema = TOOL_ARG_SCHEMAS[name];
    let args = rawArgs || {};
    if (schema) {
      const parsed = schema.safeParse(args);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues?.[0]?.message || 'Tham số không hợp lệ';
        auditLog('TOOL_INVALID_ARGS', { userId, tool: name, issue: firstIssue });
        return { error: `Tham số không hợp lệ: ${firstIssue}` };
      }
      args = parsed.data;
    }

    switch (name) {
      case 'search_available_rooms':
        return execSearchAvailableRooms(args, userId, uiPayload);
      case 'check_room_availability':
        return execCheckRoomAvailability(args, userId, userRole, uiPayload);
      case 'get_room_details':
        return execGetRoomDetails(args, userId);
      case 'propose_booking':
        return execProposeBooking(args, userId, userRole, uiPayload);
      case 'list_my_bookings':
        return execListMyBookings(args, userId, uiPayload);
      case 'cancel_booking':
        return execCancelBooking(args, userId, userRole, uiPayload);
      case 'check_in_booking':
        return execCheckInBooking(args, userId, userRole, uiPayload);
      case 'list_my_templates':
        return execListMyTemplates(userId, uiPayload);
      case 'list_favorite_rooms':
        return execListFavoriteRooms(userId);
      case 'list_pending_bookings':
        return execListPendingBookings(args, userRole, uiPayload);
      case 'approve_booking':
        return execApproveBooking(args, userId, userRole, uiPayload);
      case 'reject_booking':
        return execRejectBooking(args, userId, userRole, uiPayload);
      case 'get_room_analytics':
        return execGetRoomAnalytics(args, userRole);
      default:
        return { error: 'Hành động không được hỗ trợ.' };
    }
  };
}

async function execSearchAvailableRooms(args, userId, uiPayload) {
  const { date, startTime, endTime, durationMinutes, capacity, equipment, location, favoritesOnly } =
    args;

  if (!date || !startTime) {
    return { error: 'Thiếu ngày hoặc giờ bắt đầu.' };
  }

  const sysSettings = await settingsService.getSystemSettings();
  const resolvedEnd = resolveEndTime(startTime, endTime, durationMinutes);
  const startDt = parseVnDateTime(date, startTime);
  const endDt = parseVnDateTime(date, resolvedEnd);

  if (!startDt || !endDt || endDt <= startDt) {
    return { error: 'Khung giờ không hợp lệ (giờ kết thúc phải sau giờ bắt đầu).' };
  }

  // Load user's favorite room IDs for tagging / filtering
  const userWithFavs = await prisma.user.findUnique({
    where: { id: userId },
    select: { favoriteRooms: { select: { id: true } } },
  });
  const favSet = new Set((userWithFavs?.favoriteRooms || []).map((r) => r.id));

  const baseWhere = { isActive: true };
  if (capacity) baseWhere.capacity = { gte: Number(capacity) };
  if (location) {
    baseWhere.OR = [
      { location: { contains: location, mode: 'insensitive' } },
      { building: { contains: location, mode: 'insensitive' } },
      { floor: { contains: location, mode: 'insensitive' } },
    ];
  }
  if (favoritesOnly) {
    baseWhere.id = { in: Array.from(favSet) };
  }

  let rooms = await prisma.room.findMany({
    where: {
      ...baseWhere,
      bookings: {
        none: {
          status: { in: ['pending', 'approved'] },
          startTime: { lt: endDt },
          endTime: { gt: startDt },
        },
      },
    },
    orderBy: { capacity: 'asc' },
  });

  // Case-insensitive partial equipment filtering in JS (Postgres hasEvery is exact-case)
  if (Array.isArray(equipment) && equipment.length > 0) {
    const wanted = equipment.map((e) => e.toLowerCase().trim()).filter(Boolean);
    rooms = rooms.filter((room) => {
      const roomEq = (room.equipment || []).map((e) => e.toLowerCase());
      return wanted.every((w) => roomEq.some((re) => re.includes(w) || w.includes(re)));
    });
  }

  // Sort favorites slightly higher if capacities are close, while preserving capacity order
  const enrichedRooms = rooms.map((r) => ({
    id: r.id,
    name: r.name,
    capacity: r.capacity,
    location: r.location,
    floor: r.floor,
    building: r.building,
    equipment: r.equipment,
    autoApprove: r.autoApprove,
    isFavorite: favSet.has(r.id),
  }));

  const requestedSlot = { date, startTime, endTime: resolvedEnd };

  if (enrichedRooms.length > 0) {
    uiPayload.action = 'query_rooms';
    uiPayload.rooms = enrichedRooms;
    uiPayload.requestedSlot = requestedSlot;
    uiPayload.suggestions = [];
    uiPayload.lastContext = { date, startTime, endTime: resolvedEnd, capacity };

    return {
      found: enrichedRooms.length,
      requestedSlot,
      rooms: enrichedRooms.map((r) => ({
        id: r.id,
        name: r.name,
        capacity: r.capacity,
        location: r.location,
        equipment: r.equipment,
        autoApprove: r.autoApprove,
        isFavorite: r.isFavorite,
      })),
    };
  }

  // No rooms available -> compute up to 3 alternative slots
  const actualDuration = toMinutes(resolvedEnd) - toMinutes(startTime);
  const offsets = [30, 60, 90, 120, -30, -60, 180];
  const suggestions = [];

  for (const offset of offsets) {
    if (suggestions.length >= 3) break;
    const altStart = addMinutesWithinHours(
      startTime,
      offset,
      sysSettings.workHourStart,
      sysSettings.workHourEnd
    );
    if (!altStart) continue;
    const altEnd = addMinutesWithinHours(
      altStart,
      actualDuration,
      sysSettings.workHourStart,
      sysSettings.workHourEnd
    );
    if (!altEnd) continue;

    const altStartDt = parseVnDateTime(date, altStart);
    const altEndDt = parseVnDateTime(date, altEnd);
    if (!altStartDt || !altEndDt || altStartDt < new Date()) continue;

    const altRooms = await prisma.room.findMany({
      where: {
        ...baseWhere,
        bookings: {
          none: {
            status: { in: ['pending', 'approved'] },
            startTime: { lt: altEndDt },
            endTime: { gt: altStartDt },
          },
        },
      },
      select: { id: true, equipment: true },
    });

    let matchedAlt = altRooms;
    if (Array.isArray(equipment) && equipment.length > 0) {
      const wanted = equipment.map((e) => e.toLowerCase().trim()).filter(Boolean);
      matchedAlt = altRooms.filter((room) => {
        const roomEq = (room.equipment || []).map((e) => e.toLowerCase());
        return wanted.every((w) => roomEq.some((re) => re.includes(w) || w.includes(re)));
      });
    }

    if (matchedAlt.length > 0) {
      suggestions.push({
        date,
        startTime: altStart,
        endTime: altEnd,
        roomCount: matchedAlt.length,
      });
    }
  }

  uiPayload.action = 'query_rooms';
  uiPayload.rooms = [];
  uiPayload.requestedSlot = requestedSlot;
  uiPayload.suggestions = suggestions;
  uiPayload.lastContext = { date, startTime, endTime: resolvedEnd, capacity };

  return {
    found: 0,
    requestedSlot,
    alternativeSlots: suggestions,
  };
}

async function execCheckRoomAvailability(args, userId, userRole, uiPayload) {
  const { roomId, roomName, date, startTime, endTime } = args;
  const room = await resolveRoom(roomId, roomName);
  if (!room) {
    return { error: `Không tìm thấy phòng họp "${sanitizeDbText(roomName || roomId || '', 80)}".` };
  }

  const dayStart = parseVnDateTime(date, startTime || '00:00');
  const dayEnd = parseVnDateTime(
    date,
    endTime || (startTime ? resolveEndTime(startTime, null, 60) : '23:59')
  );

  if (!dayStart || !dayEnd || dayEnd <= dayStart) {
    return { error: 'Ngày hoặc khung giờ không hợp lệ.' };
  }

  const isPrivileged = userRole === 'admin' || userRole === 'approver';

  const bookings = await prisma.booking.findMany({
    where: {
      roomId: room.id,
      status: { in: ['pending', 'approved'] },
      startTime: { lt: dayEnd },
      endTime: { gt: dayStart },
    },
    orderBy: { startTime: 'asc' },
    include: { user: { select: { fullName: true } } },
  });

  uiPayload.lastContext = {
    roomId: room.id,
    roomName: room.name,
    date,
    startTime: startTime || undefined,
    endTime: endTime || undefined,
  };

  return {
    room: {
      id: room.id,
      name: sanitizeDbText(room.name, 100),
      capacity: room.capacity,
      location: sanitizeDbText(room.location, 150),
      autoApprove: room.autoApprove,
    },
    date,
    checkedRange: startTime ? `${startTime}–${formatVnTime(dayEnd)}` : 'Cả ngày',
    available: bookings.length === 0,
    bookings: bookings.map((b) => {
      const canSeeDetails = isPrivileged || b.userId === userId;
      return {
        title: canSeeDetails ? sanitizeDbText(b.title, 150) : 'Đã được đặt',
        status: b.status,
        startTime: formatVnTime(b.startTime),
        endTime: formatVnTime(b.endTime),
        ...(canSeeDetails && b.user?.fullName
          ? { bookedBy: sanitizeDbText(b.user.fullName, 100) }
          : {}),
      };
    }),
  };
}

async function execGetRoomDetails(args, userId) {
  const { roomName } = args;
  const userWithFavs = await prisma.user.findUnique({
    where: { id: userId },
    select: { favoriteRooms: { select: { id: true } } },
  });
  const favSet = new Set((userWithFavs?.favoriteRooms || []).map((r) => r.id));

  if (roomName) {
    const room = await resolveRoom(null, roomName);
    if (!room) return { error: `Không tìm thấy phòng "${roomName}".` };
    return {
      room: {
        id: room.id,
        name: room.name,
        capacity: room.capacity,
        location: room.location,
        building: room.building,
        floor: room.floor,
        equipment: room.equipment,
        autoApprove: room.autoApprove,
        isFavorite: favSet.has(room.id),
      },
    };
  }

  const rooms = await prisma.room.findMany({
    where: { isActive: true },
    orderBy: { name: 'asc' },
  });
  return {
    total: rooms.length,
    rooms: rooms.map((r) => ({
      id: r.id,
      name: r.name,
      capacity: r.capacity,
      location: r.location,
      equipment: r.equipment,
      autoApprove: r.autoApprove,
      isFavorite: favSet.has(r.id),
    })),
  };
}

async function execProposeBooking(args, userId, userRole, uiPayload) {
  const { roomId, roomName, date, startTime, endTime, durationMinutes, title } = args;

  const room = await resolveRoom(roomId, roomName);
  if (!room) {
    return {
      error: `Không tìm thấy phòng "${sanitizeDbText(roomName || roomId || '', 80)}". Vui lòng chọn một phòng hợp lệ.`,
    };
  }
  if (!room.isActive) {
    return { error: `Phòng ${sanitizeDbText(room.name, 100)} hiện đang tạm ngưng hoạt động.` };
  }

  const resolvedEnd = resolveEndTime(startTime, endTime, durationMinutes);
  const startDt = parseVnDateTime(date, startTime);
  const endDt = parseVnDateTime(date, resolvedEnd);

  if (!startDt || !endDt || endDt <= startDt) {
    return { error: 'Khung giờ không hợp lệ (giờ kết thúc phải sau giờ bắt đầu).' };
  }

  // Validate against live SystemSettings
  const now = new Date();
  if (startDt < new Date(now.getTime() - 5 * 60 * 1000)) {
    return { error: 'Không thể đặt phòng trong quá khứ.' };
  }

  const sysSettings = await settingsService.getSystemSettings();
  const startMin = toMinutes(startTime);
  const endMin = toMinutes(resolvedEnd);
  const workStartMin = toMinutes(sysSettings.workHourStart);
  const workEndMin = toMinutes(sysSettings.workHourEnd);

  if (startMin < workStartMin || endMin > workEndMin) {
    return {
      error: `Khung giờ nằm ngoài giờ hoạt động (${sysSettings.workHourStart} – ${sysSettings.workHourEnd}).`,
    };
  }

  const durationMin = endMin - startMin;
  if (durationMin < sysSettings.minBookingDurationMin) {
    return { error: `Thời lượng tối thiểu là ${sysSettings.minBookingDurationMin} phút.` };
  }
  if (durationMin > sysSettings.maxBookingDurationMin) {
    return { error: `Thời lượng tối đa là ${sysSettings.maxBookingDurationMin} phút.` };
  }

  const maxAdvance = new Date(now);
  maxAdvance.setDate(maxAdvance.getDate() + sysSettings.maxBookingDaysAhead);
  if (startDt > maxAdvance) {
    return { error: `Chỉ có thể đặt trước tối đa ${sysSettings.maxBookingDaysAhead} ngày.` };
  }

  // Check overlapping bookings
  const conflicts = await prisma.booking.findMany({
    where: {
      roomId: room.id,
      status: { in: ['pending', 'approved'] },
      startTime: { lt: endDt },
      endTime: { gt: startDt },
    },
    select: { userId: true, title: true, startTime: true, endTime: true, status: true },
    take: 3,
  });

  if (conflicts.length > 0) {
    const isPrivileged = userRole === 'admin' || userRole === 'approver';
    return {
      error: `Phòng ${sanitizeDbText(room.name, 100)} đã có lịch trùng trong khung giờ ${startTime}–${resolvedEnd} ngày ${date}.`,
      conflicts: conflicts.map((c) => ({
        title: isPrivileged || c.userId === userId ? sanitizeDbText(c.title, 150) : 'Đã được đặt',
        startTime: formatVnTime(c.startTime),
        endTime: formatVnTime(c.endTime),
        status: c.status,
      })),
    };
  }

  const proposal = {
    roomId: room.id,
    roomName: room.name,
    location: room.location,
    capacity: room.capacity,
    autoApprove: room.autoApprove,
    title: title || `Họp tại ${room.name}`,
    startTime: startDt.toISOString(),
    endTime: endDt.toISOString(),
  };

  uiPayload.action = 'propose_booking';
  uiPayload.proposal = proposal;
  uiPayload.lastContext = {
    roomId: room.id,
    roomName: room.name,
    date,
    startTime,
    endTime: resolvedEnd,
    title: proposal.title,
  };

  return {
    readyToConfirm: true,
    proposal: {
      roomName: room.name,
      title: proposal.title,
      date,
      startTime,
      endTime: resolvedEnd,
      autoApprove: room.autoApprove,
    },
  };
}

async function execListMyBookings(args, userId, uiPayload) {
  const { date, startDate, endDate, status } = args;
  const where = { userId };

  if (date) {
    where.startTime = {
      gte: parseVnDateTime(date, '00:00'),
      lte: parseVnDateTime(date, '23:59'),
    };
  } else if (startDate || endDate) {
    where.startTime = {};
    if (startDate) where.startTime.gte = parseVnDateTime(startDate, '00:00');
    if (endDate) where.startTime.lte = parseVnDateTime(endDate, '23:59');
  } else {
    const now = new Date();
    const next14 = new Date(now);
    next14.setDate(next14.getDate() + 14);
    where.startTime = { gte: now, lte: next14 };
    if (!status) {
      where.status = { in: ['pending', 'approved'] };
    }
  }

  if (status) where.status = status;

  const bookings = await prisma.booking.findMany({
    where,
    orderBy: { startTime: 'asc' },
    take: 10,
    include: {
      room: { select: { id: true, name: true, location: true } },
    },
  });

  uiPayload.action = 'list_bookings';
  uiPayload.bookings = bookings;

  return {
    count: bookings.length,
    bookings: bookings.map((b) => ({
      id: b.id,
      title: b.title,
      roomName: b.room?.name,
      date: formatVnDate(b.startTime),
      startTime: formatVnTime(b.startTime),
      endTime: formatVnTime(b.endTime),
      status: b.status,
      checkedIn: b.checkedIn,
    })),
  };
}

async function execCancelBooking(args, userId, userRole, uiPayload) {
  const { bookingId, bookingTitle } = args;
  let booking = null;

  if (bookingId) {
    booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: { room: { select: { name: true } } },
    });
  } else if (bookingTitle) {
    const matches = await prisma.booking.findMany({
      where: {
        ...(userRole === 'admin' ? {} : { userId }),
        title: { contains: bookingTitle, mode: 'insensitive' },
        status: { in: ['pending', 'approved'] },
      },
      include: { room: { select: { id: true, name: true, location: true } } },
      orderBy: { startTime: 'asc' },
      take: 5,
    });

    if (matches.length === 0) {
      return { error: `Không tìm thấy lịch họp nào tên "${bookingTitle}" có thể hủy.` };
    }
    if (matches.length > 1) {
      uiPayload.bookings = matches;
      return {
        ambiguous: true,
        message: `Tìm thấy ${matches.length} lịch họp trùng tên. Hãy hỏi người dùng muốn hủy lịch nào.`,
        matches: matches.map((m) => ({
          id: m.id,
          title: m.title,
          roomName: m.room?.name,
          date: formatVnDate(m.startTime),
          startTime: formatVnTime(m.startTime),
        })),
      };
    }
    booking = matches[0];
  }

  if (!booking) {
    return { error: 'Không tìm thấy booking cần hủy. Vui lòng cung cấp tiêu đề hoặc ID booking.' };
  }

  const cancelled = await bookingService.cancel(booking.id, { id: userId, role: userRole });
  auditLog('AI_TOOL_CANCEL_BOOKING', { userId, userRole, bookingId: cancelled.id });
  uiPayload.action = 'cancel_booking';
  uiPayload.booking = cancelled;

  return {
    cancelled: true,
    booking: {
      id: cancelled.id,
      title: cancelled.title,
      roomName: cancelled.room?.name || booking.room?.name,
      date: formatVnDate(cancelled.startTime),
      startTime: formatVnTime(cancelled.startTime),
    },
  };
}

async function execCheckInBooking(args, userId, userRole, uiPayload) {
  const { bookingId, bookingTitle } = args;
  let booking = null;

  if (bookingId) {
    booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: { room: { select: { name: true } } },
    });
  } else if (bookingTitle) {
    booking = await prisma.booking.findFirst({
      where: {
        userId,
        title: { contains: bookingTitle, mode: 'insensitive' },
        status: 'approved',
        checkedIn: false,
      },
      orderBy: { startTime: 'asc' },
      include: { room: { select: { name: true } } },
    });
  } else {
    // Auto-find the user's nearest approved un-checked-in booking within ±30 mins
    const now = new Date();
    booking = await prisma.booking.findFirst({
      where: {
        userId,
        status: 'approved',
        checkedIn: false,
        startTime: {
          gte: new Date(now.getTime() - 30 * 60 * 1000),
          lte: new Date(now.getTime() + 15 * 60 * 1000),
        },
      },
      orderBy: { startTime: 'asc' },
      include: { room: { select: { name: true } } },
    });
  }

  if (!booking) {
    return {
      error: 'Không tìm thấy lịch họp đã duyệt nào trong khung giờ check-in hiện tại.',
    };
  }

  const updated = await bookingService.checkIn(booking.id, userId, userRole);
  auditLog('AI_TOOL_CHECKIN_BOOKING', { userId, userRole, bookingId: updated.id });
  uiPayload.action = 'check_in_booking';
  uiPayload.booking = updated;

  return {
    checkedIn: true,
    booking: {
      id: updated.id,
      title: updated.title,
      roomName: booking.room?.name,
      checkInTime: formatVnTime(updated.checkInTime),
    },
  };
}

async function execListMyTemplates(userId, uiPayload) {
  const templates = await templateService.getByUser(userId);
  uiPayload.templates = templates.map((t) => ({
    id: t.id,
    name: t.name,
    title: t.title,
    roomId: t.roomId,
    roomName: t.room?.name || null,
    startTime: formatTimeOnlyField(t.startTime),
    endTime: formatTimeOnlyField(t.endTime),
  }));

  return {
    count: uiPayload.templates.length,
    templates: uiPayload.templates,
  };
}

async function execListFavoriteRooms(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      favoriteRooms: {
        where: { isActive: true },
        select: { id: true, name: true, capacity: true, location: true, equipment: true, autoApprove: true },
      },
    },
  });
  const rooms = user?.favoriteRooms || [];
  return { count: rooms.length, rooms };
}

// ─── Approver / Admin Tools ──────────────────────────────────────────────────

async function execListPendingBookings(args, userRole, uiPayload) {
  if (!['admin', 'approver'].includes(userRole)) {
    return { error: 'Bạn không có quyền xem danh sách chờ duyệt.' };
  }
  const limit = Math.min(Number(args.limit) || 10, 20);
  const bookings = await prisma.booking.findMany({
    where: { status: 'pending', endTime: { gt: new Date() } },
    orderBy: { startTime: 'asc' },
    take: limit,
    include: {
      room: { select: { id: true, name: true, location: true } },
      user: { select: { id: true, fullName: true, email: true } },
    },
  });

  uiPayload.action = 'list_pending_bookings';
  uiPayload.pendingBookings = bookings;

  return {
    count: bookings.length,
    pendingBookings: bookings.map((b) => ({
      id: b.id,
      title: b.title,
      roomName: b.room?.name,
      requester: b.user?.fullName,
      date: formatVnDate(b.startTime),
      startTime: formatVnTime(b.startTime),
      endTime: formatVnTime(b.endTime),
    })),
  };
}

async function execApproveBooking(args, userId, userRole, uiPayload) {
  if (!['admin', 'approver'].includes(userRole)) {
    return { error: 'Bạn không có quyền duyệt lịch đặt phòng.' };
  }
  let targetId = args.bookingId;
  if (!targetId && args.bookingTitle) {
    const match = await prisma.booking.findFirst({
      where: {
        status: 'pending',
        title: { contains: args.bookingTitle, mode: 'insensitive' },
      },
      orderBy: { startTime: 'asc' },
    });
    if (!match) return { error: `Không tìm thấy yêu cầu chờ duyệt tên "${args.bookingTitle}".` };
    targetId = match.id;
  }
  if (!targetId) return { error: 'Vui lòng cung cấp ID hoặc tiêu đề booking cần duyệt.' };

  const approved = await bookingService.approve(targetId, userId);
  auditLog('AI_TOOL_APPROVE_BOOKING', { userId, userRole, bookingId: approved.id });
  uiPayload.action = 'approve_booking';
  uiPayload.booking = approved;

  return {
    approved: true,
    booking: {
      id: approved.id,
      title: approved.title,
      roomName: approved.room?.name,
      requester: approved.user?.fullName,
      date: formatVnDate(approved.startTime),
      startTime: formatVnTime(approved.startTime),
    },
  };
}

async function execRejectBooking(args, userId, userRole, uiPayload) {
  if (!['admin', 'approver'].includes(userRole)) {
    return { error: 'Bạn không có quyền từ chối lịch đặt phòng.' };
  }
  let targetId = args.bookingId;
  if (!targetId && args.bookingTitle) {
    const match = await prisma.booking.findFirst({
      where: {
        status: 'pending',
        title: { contains: args.bookingTitle, mode: 'insensitive' },
      },
      orderBy: { startTime: 'asc' },
    });
    if (!match) return { error: `Không tìm thấy yêu cầu chờ duyệt tên "${args.bookingTitle}".` };
    targetId = match.id;
  }
  if (!targetId) return { error: 'Vui lòng cung cấp ID hoặc tiêu đề booking cần từ chối.' };

  const rejected = await bookingService.reject(
    targetId,
    userId,
    args.reason || 'Không phù hợp lịch trình'
  );
  auditLog('AI_TOOL_REJECT_BOOKING', { userId, userRole, bookingId: rejected.id });
  uiPayload.action = 'reject_booking';
  uiPayload.booking = rejected;

  return {
    rejected: true,
    booking: {
      id: rejected.id,
      title: rejected.title,
      roomName: rejected.room?.name,
      reason: rejected.rejectionReason,
    },
  };
}

async function execGetRoomAnalytics(args, userRole) {
  if (!['admin', 'approver'].includes(userRole)) {
    return { error: 'Bạn không có quyền xem thống kê hệ thống.' };
  }

  const now = new Date();
  const defaultStart = new Date(now);
  defaultStart.setDate(defaultStart.getDate() - 7);

  const startDate = args.startDate ? parseVnDateTime(args.startDate, '00:00') : defaultStart;
  const endDate = args.endDate ? parseVnDateTime(args.endDate, '23:59') : now;

  const [overview, roomUsage] = await Promise.all([
    dashboardService.getOverview({ startDate, endDate }),
    dashboardService.getRoomUsage({ startDate, endDate }),
  ]);

  return {
    period: {
      startDate: formatVnDate(startDate),
      endDate: formatVnDate(endDate),
    },
    overview,
    topRooms: roomUsage.slice(0, 5),
  };
}

module.exports = {
  getToolsForRole,
  createToolExecutor,
};
