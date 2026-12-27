# Meeting Groups & Real-time Team Collaboration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Meeting Groups to RoomSync so any user can create teams, chat in real time over Socket.IO (with typing indicators, online presence, and pinned messages), share member-gated documents, and attach groups to bookings to automatically notify all members.

**Architecture:** Extend Prisma PostgreSQL schema with `Group`, `GroupMember`, `GroupMessage`, `GroupDocument`, and optional `groupId` on `Booking`/`RecurringBooking`. Run a JWT-authenticated Socket.IO server alongside Express in `server.js` with room-scoped membership enforcement, lock `/uploads` static serving down to `/uploads/avatars` only so group documents are served exclusively via authenticated download endpoints, and build a two-pane flat enterprise Groups workspace in React connected to `socket.io-client` and integrated into `BookingCreatePage`, `BookingDetailPage`, and Notifications.

**Tech Stack:** Node.js, Express, Prisma, PostgreSQL, Zod, Multer, Socket.IO (`socket.io` + `socket.io-client`), React 18, React Router v6, i18next, Vite, Nginx.

**Spec:** `docs/superpowers/specs/2026-12-27-meeting-groups-design.md`

## Global Constraints

- Any authenticated user (`admin`, `approver`, `user`) can create a group and becomes `owner`.
- Group documents: max `10 MB`, stored in `backend/uploads/group-docs/`, allowed types: PDF, DOC/DOCX, XLS/XLSX, PPT/PPTX, PNG/JPEG/WEBP, TXT/MD/CSV, ZIP; never exposed as public static files.
- Static `/uploads` must only serve `/uploads/avatars` publicly so `uploads/group-docs` is unreachable without JWT + membership verification.
- Chat messages: max `2000` characters, plain text rendered safely without `dangerouslySetInnerHTML`.
- Booking `groupId` must remain optional and 100% backward-compatible with existing single and recurring booking flows.
- UI must strictly follow the flat enterprise palette (`#0F62FE` accent, `#F6F8FA` / `#0D1117` surfaces, 1px hairline borders, Feather icons, zero emojis, Light + Dark mode, `vi` + `en` i18n).

## Review Focus

- **Non-member unauthorized access (REST + Socket.IO + File Download):** A valid logged-in user who is NOT in a group tries to join `group:<id>` over Socket.IO, post/read messages, or download a document ID directly → must be rejected (`403` / socket error) without leaking data.
- **Sole owner leaving a group:** When the only `owner` leaves a group that still has members, the earliest-joined remaining member must be auto-promoted to `owner`; when the last remaining member leaves, the group (and its stored document files on disk) must be cleanly deleted.
- **Malicious upload / path traversal:** Uploading disallowed extensions (`.html`, `.svg`, `.js`, `.exe`) or oversized (>10MB) files must fail cleanly (`400`), and downloads must resolve `path.basename(doc.storedName)` inside `uploads/group-docs/`.
- **Booking with invalid/non-member `groupId`:** Submitting a booking with a `groupId` the user does not belong to (and is not `admin`) must fail with `403`, while omitting `groupId` or passing `null`/`""` must preserve existing booking behavior.
- **Multi-tab presence & token refresh:** A user with two tabs open in the same group must remain listed as online when closing only one tab, and only leave online presence when all their sockets disconnect.

---

### Task 1: Database Schema, Dependencies & Static Upload Lockdown

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Modify: `backend/package.json` (install `socket.io`)
- Modify: `frontend/package.json` (install `socket.io-client`)
- Modify: `backend/src/app.js`
- Modify: `frontend/vite.config.js`
- Modify: `frontend/nginx.conf`

**Interfaces:**
- Produces: Prisma models `Group`, `GroupMember`, `GroupDocument`, `GroupMessage`, enums `GroupRole`, `GroupMessageType`, updated `NotificationType` (`group_meeting_created`, `group_added`), optional `groupId` on `Booking` and `RecurringBooking`; static serving locked to `/uploads/avatars`; `/socket.io` WS proxy in Vite & Nginx.

- [ ] **Step 1: Install `socket.io` in `backend` and `socket.io-client` in `frontend`**
  Run: `cd backend; npm install socket.io` and `cd frontend; npm install socket.io-client`
  Expected: Both install cleanly with exit code 0.

- [ ] **Step 2: Update `backend/prisma/schema.prisma`**
  Add `GroupRole` (`owner`, `member`), `GroupMessageType` (`text`, `file`, `system`), extend `NotificationType` with `group_meeting_created` and `group_added`, add `Group`, `GroupMember`, `GroupDocument`, `GroupMessage` models per Spec §4, add nullable `groupId` + `group` relation (`onDelete: SetNull`) to `Booking` and `RecurringBooking`, and add inverse relations on `User` and `Booking`.

- [ ] **Step 3: Sync database and regenerate Prisma Client**
  Run: `cd backend; npx prisma db push; npx prisma generate`
  Expected: `Your database is now in sync with your Prisma schema` and Prisma Client generated with `group`, `groupMember`, `groupDocument`, `groupMessage` delegates.

- [ ] **Step 4: Lock down `/uploads` in `backend/src/app.js` and add `/socket.io` WS proxies in `frontend/vite.config.js` and `frontend/nginx.conf`**
  - In `backend/src/app.js`: replace `app.use('/uploads', express.static(...))` with `app.use('/uploads/avatars', express.static(path.join(__dirname, '../uploads/avatars')))`.
  - In `frontend/vite.config.js`: add `'/socket.io': { target: process.env.VITE_PROXY_TARGET || 'http://localhost:5000', ws: true, changeOrigin: true }`.
  - In `frontend/nginx.conf`: add `location /socket.io/` block with `proxy_http_version 1.1`, `Upgrade $http_upgrade`, `Connection "upgrade"`, `proxy_read_timeout 3600s`.

- [ ] **Step 5: Verify schema & module load**
  Run: `cd backend; node -e "const p = require('./src/config/database'); console.log(Boolean(p.group && p.groupMember && p.groupMessage && p.groupDocument))"`
  Expected: `true`

- [ ] **Step 6: Commit**
  Commit schema, dependencies, static lockdown, and proxy config.

---

### Task 2: Socket.IO Server & Real-time Presence Infrastructure

**Files:**
- Create: `backend/src/config/socket.js`
- Modify: `backend/src/server.js`

**Interfaces:**
- Consumes: `verifyToken` from `backend/src/utils/jwt.js`, `prisma` from `backend/src/config/database.js`.
- Produces (`backend/src/config/socket.js`):
  - `initSocket(httpServer)` -> `SocketIOServer`
  - `getIO()` -> `SocketIOServer | null`
  - `emitToGroup(groupId, event, payload)` -> `void`
  - `emitToUser(userId, event, payload)` -> `void`
  - `getOnlineUserIds(groupId)` -> `string[]`

- [ ] **Step 1: Write unit test script `backend/tests/socket.presence.test.js` (or Node assertion runner)**
  Test multi-tab presence logic: adding 2 sockets for `userA` in `group1`, disconnecting 1 socket keeps `userA` in `getOnlineUserIds('group1')`, disconnecting the 2nd removes `userA`.

- [ ] **Step 2: Implement `backend/src/config/socket.js`**
  - Attach Socket.IO to HTTP server with CORS matching `app.js`.
  - JWT handshake middleware verifying `socket.handshake.auth?.token`, loading active user from DB (`isActive === true`), attaching `socket.user`.
  - Join personal room `user:${socket.user.id}` automatically on connect.
  - Handle `group:join` (verify `prisma.groupMember.findUnique` before joining `group:${groupId}`, update multi-tab presence map, emit `group:presence`), `group:leave`, `group:typing` (verify membership, broadcast to `socket.to('group:' + groupId)`), `group:mark_read` (update `lastReadAt`), and `disconnect` (clean up all joined group presence sets and broadcast updated `group:presence`).
  - Export `initSocket`, `getIO`, `emitToGroup`, `emitToUser`, `getOnlineUserIds`, and pure helper `PresenceTracker` for testing.

- [ ] **Step 3: Wire `http.createServer(app)` and `initSocket(server)` in `backend/src/server.js`**
  Replace `app.listen(PORT, ...)` with `httpServer.listen(PORT, ...)` and close `httpServer` in `gracefulShutdown`.

- [ ] **Step 4: Run verification test & ESLint**
  Run: `cd backend; node tests/socket.presence.test.js; npx eslint src/config/socket.js src/server.js`
  Expected: `PASS` and 0 ESLint errors.

- [ ] **Step 5: Commit**

---

### Task 3: Group Upload Middleware, Validators & Repository

**Files:**
- Modify: `backend/src/middlewares/upload.middleware.js`
- Create: `backend/src/validators/group.validator.js`
- Create: `backend/src/repositories/group.repository.js`

**Interfaces:**
- Produces (`upload.middleware.js`): `uploadGroupDocument` (Multer middleware saving to `backend/uploads/group-docs/`, max `10MB`, strict MIME + extension allowlist rejecting `.html`, `.svg`, `.js`, `.exe`, `.sh`, etc.) and `GROUP_DOCS_DIR`.
- Produces (`group.validator.js`): Zod schemas `createGroupSchema`, `updateGroupSchema`, `addMembersSchema`, `updateMemberRoleSchema`, `sendMessageSchema`.
- Produces (`group.repository.js`): CRUD & query helpers for `Group`, `GroupMember`, `GroupMessage`, `GroupDocument`, and `searchActiveUsers(query, excludeGroupId)`.

- [ ] **Step 1: Add `uploadGroupDocument` & `GROUP_DOCS_DIR` to `backend/src/middlewares/upload.middleware.js`**
  Enforce both extension allowlist (`.pdf`, `.doc`, `.docx`, `.xls`, `.xlsx`, `.ppt`, `.pptx`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.txt`, `.md`, `.csv`, `.zip`) and MIME allowlist, `10 * 1024 * 1024` byte limit, safe sanitized filename `doc-<timestamp>-<random><ext>`, preserving existing `uploadAvatar`.

- [ ] **Step 2: Create `backend/src/validators/group.validator.js`**
  Define Zod schemas: `name` (2–100 chars), `description` (optional, max 500 chars), `memberIds` (optional array of UUIDs, max 50), `role` (`owner` | `member`), `content` (1–2000 chars), `documentId` (optional UUID).

- [ ] **Step 3: Create `backend/src/repositories/group.repository.js`**
  Implement `findUserGroups(userId)` (including member count, last message, unread count based on `lastReadAt`), `findByIdWithDetails(groupId)`, `findMembership(groupId, userId)`, `createGroup(...)`, `updateGroup(...)`, `deleteGroup(groupId)`, `addMembers(...)`, `updateMemberRole(...)`, `removeMember(...)`, `getMessages(groupId, cursor, limit)`, `createMessage(...)`, `findMessageById(msgId)`, `togglePinMessage(msgId, isPinned)`, `deleteMessage(msgId)`, `getDocuments(groupId)`, `createDocument(...)`, `findDocumentById(docId)`, `deleteDocument(docId)`, `getGroupBookings(groupId)`, and `searchActiveUsers(q)`.

- [ ] **Step 4: Run validation & upload filter checks + ESLint**
  Run node assertions testing rejected `.html`/`.exe` filenames, valid `.pdf` filename, Zod rejection of >2000 char message, and `npx eslint`.
  Expected: `PASS` and 0 ESLint errors.

- [ ] **Step 5: Commit**

---

### Task 4: Group Service, Controller, Routes & Security Enforcement

**Files:**
- Create: `backend/src/services/group.service.js`
- Create: `backend/src/controllers/group.controller.js`
- Create: `backend/src/routes/group.routes.js`
- Modify: `backend/src/routes/index.js`

**Interfaces:**
- Consumes: `groupRepository`, `notificationService`, `emailService`, `emitToGroup`, `emitToUser`, `getOnlineUserIds`, `GROUP_DOCS_DIR`.
- Produces: REST API mounted at `/api/groups` covering all 17 endpoints in Spec §5, plus `groupService.notifyGroupBookingEvent(groupId, actorId, booking, eventType)` consumed by Task 5.

- [ ] **Step 1: Implement `backend/src/services/group.service.js`**
  - Enforce membership on every read/chat/document/booking call (`403` for non-members).
  - Enforce `owner` role on edit/delete/add-member/remove-other/role-change (system `admin` may also delete group or document).
  - Handle sole-owner leave logic cleanly: if leaving user is the last member, delete group + unlink stored files from `GROUP_DOCS_DIR`; if leaving user is the only `owner` and others remain, promote earliest-joined member to `owner` before removing leaver.
  - On document download, resolve `path.join(GROUP_DOCS_DIR, path.basename(doc.storedName))` and verify file exists.
  - On document upload with `postToChat=true`, create `GroupMessage` (`type: 'file'`, `documentId`), broadcast `group:document_added` and `group:message` via Socket.IO.
  - On member addition, create `group_added` in-app notification for each newly added user and emit `group:members_updated`.
  - Implement `notifyGroupBookingEvent(groupId, actorId, booking, eventType)`:
    - On `created`: notify all other group members with `group_meeting_created` (in-app + fire-and-forget email if SMTP configured) and post a `type: 'system'` message with `bookingId` into group chat + emit `group:message`.
    - On `approved` / `cancelled`: notify other group members in-app about the status update.

- [ ] **Step 2: Create `backend/src/controllers/group.controller.js` and `backend/src/routes/group.routes.js`, mount in `backend/src/routes/index.js`**
  Ensure `/users/search` route is registered *before* `/:id` so Express doesn't match `users` as `:id`.

- [ ] **Step 3: Write and run integration test script `backend/tests/group.service.test.js`**
  Test against live local DB (cleaning up created test group at the end):
  1. Regular user creates group -> becomes `owner`.
  2. Non-member trying to read group/messages/documents -> rejected with `403`.
  3. Owner adds second user -> second user can post message & upload record; sole owner leaves -> second user auto-promoted to `owner`; last user leaves -> group deleted cleanly.
  Run: `cd backend; node tests/group.service.test.js; npx eslint src/services/group.service.js src/controllers/group.controller.js src/routes/group.routes.js`
  Expected: `ALL_GROUP_SERVICE_TESTS_PASSED` and 0 ESLint errors.

- [ ] **Step 4: Commit**

---

### Task 5: Booking, Recurring, Notification & Email Integration

**Files:**
- Modify: `backend/src/validators/booking.validator.js`
- Modify: `backend/src/validators/recurring.validator.js`
- Modify: `backend/src/repositories/booking.repository.js`
- Modify: `backend/src/services/booking.service.js`
- Modify: `backend/src/services/recurring.service.js`
- Modify: `backend/src/services/email.service.js`
- Modify: `backend/src/utils/emailTemplates.js`

**Interfaces:**
- Consumes: `groupRepository.findMembership`, `groupService.notifyGroupBookingEvent`.
- Produces: Optional `groupId` accepted on `POST /api/bookings` and `POST /api/bookings/recurring`, `booking.group` included in booking queries, group members allowed in `bookingService.getById`, automatic group notifications & chat system card on booking create/approve/cancel.

- [ ] **Step 1: Add optional `groupId` (`z.string().uuid().nullable().optional()`) to `createBookingSchema` and `createRecurringSchema`**
  Normalize empty string `""` to `undefined`/`null` so existing callers remain unaffected.

- [ ] **Step 2: Include `group: { select: { id: true, name: true } }` in `bookingRepository.findAll`, `findById`, `create`, `updateStatus`, `update`**

- [ ] **Step 3: Update `bookingService.create`, `getById`, `approve`, `cancel`, and `recurringService.create`**
  - In `bookingService.create` & `recurringService.create`: if `groupId` is provided, verify `groupRepository.findMembership(groupId, userId)` (unless `admin` — check user role or membership; throw `403` if non-member). Save `groupId` on booking(s), then trigger `groupService.notifyGroupBookingEvent(groupId, userId, booking, 'created')` fire-and-forget.
  - In `bookingService.getById`: allow access if `isOwner || role === 'approver' || role === 'admin' || (booking.groupId && await groupRepository.findMembership(booking.groupId, userId))`.
  - In `bookingService.approve` & `cancel`: if `updatedBooking.groupId`, trigger `notifyGroupBookingEvent` fire-and-forget.

- [ ] **Step 4: Add `sendGroupMeetingInvitation` to `email.service.js` and template to `emailTemplates.js`**

- [ ] **Step 5: Verify booking with & without `groupId` + non-member `groupId` rejection + ESLint**
  Run backend test assertions verifying `createBookingSchema` accepts omitted `groupId`, valid UUID, and `bookingService` rejects non-member `groupId` with `403`, plus `npx eslint`.
  Expected: `PASS` and 0 ESLint errors.

- [ ] **Step 6: Commit**

---

### Task 6: Frontend Services, Socket.IO Client & i18n Translations

**Files:**
- Create: `frontend/src/services/group.service.js`
- Create: `frontend/src/services/socket.service.js`
- Modify: `frontend/src/i18n/locales/vi.json`
- Modify: `frontend/src/i18n/locales/en.json`

**Interfaces:**
- Produces (`group.service.js`): `getGroups`, `createGroup`, `getGroup`, `updateGroup`, `deleteGroup`, `searchUsers`, `addMembers`, `updateMemberRole`, `removeMember`, `getMessages`, `sendMessage`, `togglePinMessage`, `deleteMessage`, `getDocuments`, `uploadDocument`, `downloadDocument`, `deleteDocument`, `getGroupBookings`.
- Produces (`socket.service.js`): `connectSocket()`, `disconnectSocket()`, `getSocket()`.

- [ ] **Step 1: Create `frontend/src/services/group.service.js`**
  Wrap all `/api/groups` endpoints using `api`, including authenticated Blob download helper for `downloadDocument(groupId, docId, filename)` (triggers browser file save without exposing public URL).

- [ ] **Step 2: Create `frontend/src/services/socket.service.js`**
  Singleton `socket.io-client` connecting to same-origin (`/socket.io`, proxied by Vite/Nginx) with `auth: () => ({ token: localStorage.getItem('accessToken') })`, auto-reconnection enabled.

- [ ] **Step 3: Add `groups.*`, `sidebar.groups`, `bookings.selectGroup`, and `notifications.types.group_*` keys to `vi.json` and `en.json`**
  Keep copy clean and concise (no emoji clutter).

- [ ] **Step 4: Verify JSON syntax & ESLint**
  Run: `cd frontend; node -e "JSON.parse(require('fs').readFileSync('src/i18n/locales/vi.json','utf8')); JSON.parse(require('fs').readFileSync('src/i18n/locales/en.json','utf8')); console.log('I18N_OK')"; npx eslint src/services/group.service.js src/services/socket.service.js`
  Expected: `I18N_OK` and 0 ESLint errors.

- [ ] **Step 5: Commit**

---

### Task 7: Frontend Groups Workspace UI (Chat, Documents, Meetings, Members)

**Files:**
- Create: `frontend/src/pages/GroupsPage.jsx`
- Create: `frontend/src/pages/GroupsPage.css`
- Create: `frontend/src/components/groups/CreateGroupModal.jsx`
- Create: `frontend/src/components/groups/AddMembersModal.jsx`
- Create: `frontend/src/components/groups/GroupChatTab.jsx`
- Create: `frontend/src/components/groups/GroupDocumentsTab.jsx`
- Create: `frontend/src/components/groups/GroupMeetingsTab.jsx`
- Create: `frontend/src/components/groups/GroupMembersTab.jsx`
- Modify: `frontend/src/App.jsx`
- Modify: `frontend/src/components/layout/Sidebar.jsx`

**Interfaces:**
- Consumes: `groupService`, `socketService`, `useAuth`, enterprise design tokens from `index.css`.
- Produces: Route `/groups` and `/groups/:groupId`, Sidebar link `groups` (`FiUsers`) visible to all roles.

- [ ] **Step 1: Create `CreateGroupModal.jsx` and `AddMembersModal.jsx`**
  Support live debounced user search (`groupService.searchUsers`), multi-select user chips, form validation, and clean enterprise modal styling.

- [ ] **Step 2: Create `GroupChatTab.jsx`**
  - Renders collapsible Pinned Messages bar at top.
  - Renders text messages, file attachment cards (with direct authenticated download button), and system meeting cards (clickable link to `/bookings/:bookingId`).
  - Message hover actions: Pin/Unpin (author/owner), Delete (author/owner).
  - Live typing indicator line (`group:typing`) + composer with file-attach button (`uploadDocument(..., postToChat=true)`) and send button.

- [ ] **Step 3: Create `GroupDocumentsTab.jsx`, `GroupMeetingsTab.jsx`, `GroupMembersTab.jsx`**
  - Documents: Upload button (10MB client check), search filter, file rows with type badge, size, uploader, date, Download & Delete actions.
  - Meetings: Group's bookings with status pills, room, date/time, click to `/bookings/:id`, and *"Đặt phòng cho nhóm"* button navigating to `/bookings/new?groupId=<id>`.
  - Members: Live online green dot using `onlineUserIds` from Socket.IO presence, role pill (`owner`/`member`), owner controls to Add Member, Promote/Demote, Remove, plus Leave Group button.

- [ ] **Step 4: Create `GroupsPage.jsx` & `GroupsPage.css` and wire routes + Sidebar**
  - Two-pane layout: left sidebar list of groups (search, unread badge, last message preview, Create button) + right workspace pane with header (group title, online count, quick *"Tạo cuộc họp"* button, Edit/Delete/Leave) and 4 tabs.
  - Subscribe to Socket.IO events (`group:message`, `group:message_updated`, `group:message_deleted`, `group:document_added`, `group:document_deleted`, `group:presence`, `group:typing`, `group:members_updated`).
  - Add `/groups` and `/groups/:groupId` routes to `App.jsx` and `groups` nav item to `Sidebar.jsx`.

- [ ] **Step 5: Lint & verify**
  Run: `cd frontend; npx eslint src/pages/GroupsPage.jsx src/components/groups/*.jsx src/App.jsx src/components/layout/Sidebar.jsx`
  Expected: 0 ESLint errors.

- [ ] **Step 6: Commit**

---

### Task 8: Integrate Groups into Booking Create, Booking Detail & Notifications UI + End-to-End Verification

**Files:**
- Modify: `frontend/src/components/bookings/BookingForm.jsx`
- Modify: `frontend/src/components/bookings/RecurringForm.jsx`
- Modify: `frontend/src/pages/BookingCreatePage.jsx`
- Modify: `frontend/src/pages/BookingDetailPage.jsx`
- Modify: `frontend/src/components/notifications/NotificationDropdown.jsx` (and/or `NotificationsPage.jsx` if type icons are mapped there)

**Interfaces:**
- Consumes: `groupService.getGroups`, `booking.group` field returned by backend.
- Produces: Optional group selector on single & recurring booking creation (supporting `?groupId=` pre-fill), linked group badge/shortcut on `BookingDetailPage`, and proper rendering for `group_meeting_created` and `group_added` notifications.

- [ ] **Step 1: Add optional "Nhóm nhận thông báo" dropdown to `BookingForm.jsx`, `RecurringForm.jsx`, and wire `groupId` in `BookingCreatePage.jsx`**
  Load user's groups via `groupService.getGroups()`, pre-select if `?groupId=` query param exists, and include `groupId` in `bookingService.createBooking` / `createRecurring` payload when selected.

- [ ] **Step 2: Display linked group on `BookingDetailPage.jsx` and update Notification type display**
  Show group name with link to `/groups/:groupId` when `booking.group` is present; render `group_meeting_created` and `group_added` notifications cleanly with Feather icons.

- [ ] **Step 3: Full Verification Suite**
  - Backend: Run `tests/socket.presence.test.js`, `tests/group.service.test.js`, verify server boots on `:5000` with Socket.IO attached, verify `/uploads/group-docs/...` is NOT publicly accessible (`404`), and run `npx eslint src/`.
  - Frontend: Run `npm run build` (`vite build`) and ESLint on all touched files.
  Expected: All tests pass, 0 ESLint errors, clean production bundle.

- [ ] **Step 4: Commit**
