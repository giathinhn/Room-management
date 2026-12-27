# Meeting Groups & Real-time Team Collaboration — Design Spec

**Date:** 2026-12-27
**Status:** Draft — awaiting approval

## 1. Intent & Why

Users currently book meeting rooms individually—there is no way to organize project teams/departments into reusable groups, notify all team members when a meeting is scheduled, discuss meeting agendas beforehand, or share meeting materials in one place.

Adding **Meeting Groups** turns RoomSync from a solo room-booking utility into a team collaboration hub:
- Any authenticated user can create a group and invite colleagues.
- When creating a meeting (single or recurring), users can attach a group to automatically notify every member in-app (and via email if SMTP is configured).
- Each group provides a **real-time Socket.IO chat** (with typing indicators and live online presence), **pinned messages**, a **secure shared document repository**, and a **group meeting schedule** with one-click meeting creation.

## 2. Approaches Considered

| Approach | Summary | Trade-offs |
|----------|---------|------------|
| **1. Reuse existing SSE (`sseManager`)** | Push group chat & document updates over the existing one-way SSE notification channel. | Zero new dependencies, no WS proxy config needed; but no native bi-directional typing indicators or clean per-room online presence tracking. |
| **2. Socket.IO for Group Realtime (Selected)** | Install `socket.io` (backend) + `socket.io-client` (frontend), attach to Node HTTP server in `server.js`, authenticate sockets with JWT, and configure `/socket.io` WebSocket proxy in Vite & Nginx. | Adds two lightweight packages and WS proxy rules, in exchange for true bi-directional real-time chat, live typing indicators, online member presence per group, and instant room-scoped broadcasts. |

**Selected:** **Approach 2 (Socket.IO)** — chosen by the user for full real-time group chat UX (typing indicators, live online presence, instant message/document sync).

## 3. Scope: Goals, Non-Goals, Anti-Goals

### Goals
- **Group Management (open to all authenticated users):**
  - Any user can create a group (`name`, optional `description`, optional accent color/tag). Creator automatically becomes `owner`.
  - Group `owner` can edit group info, delete the group, add members (searching active users by name/email), remove members, or transfer ownership (`owner` ↔ `member`).
  - Any member can view group details and leave a group (if the sole `owner` leaves and other members remain, ownership must be transferred first or auto-promoted to the earliest member; if last member leaves, group is deleted).
- **Real-time Group Chat (Socket.IO):**
  - JWT-authenticated Socket.IO connection (`socket.handshake.auth.token`), verifying user exists & `isActive === true`.
  - Room-scoped channels (`group:<groupId>`) — server verifies `GroupMember` membership before allowing `group:join` or any event.
  - Real-time message delivery, typing indicators (`group:typing`), live online member list per group (`group:presence`), message pinning (`isPinned` toggle by owner or author), message deletion (by author or owner), and inline file attachment messages.
  - Unread message badge / last message preview in the group list.
- **Group Document Repository:**
  - Upload files up to **10 MB** via `multer` into `backend/uploads/group-docs/` (allowed types: PDF, DOC/DOCX, XLS/XLSX, PPT/PPTX, PNG/JPEG/WEBP, TXT/MD/CSV, ZIP).
  - Files are **NOT** exposed as unauthenticated public static files — downloads go through `GET /api/groups/:id/documents/:docId/download` which verifies JWT and group membership (or system `admin`).
  - Uploading a document can optionally post a linked attachment message into group chat and broadcast via Socket.IO.
  - Delete document allowed for uploader, group `owner`, or system `admin` (removes both DB record and disk file).
- **Meeting & Notification Integration:**
  - Add nullable `groupId` FK on `Booking` (and `RecurringBooking`).
  - On `BookingCreatePage` (`BookingForm` + `RecurringForm`), add an optional **"Gửi thông báo tới nhóm"** dropdown listing groups the current user belongs to. Also support `?groupId=<uuid>` pre-fill when clicking *"Tạo cuộc họp cho nhóm"* from inside a group.
  - When a booking with `groupId` is created:
    - Verify the creator is a member of that group (or system `admin`).
    - Send in-app notification (`group_meeting_created`) to all other group members (and email notification via `emailService` if SMTP is configured).
    - Post an automatic **system card message** into the group's chat (e.g., *"Nguyễn Văn A đã đặt cuộc họp 'Sprint Planning' tại Phòng Emerald · 09:00–10:30 ngày 28/12"*) and emit via Socket.IO so everyone sees it immediately!
  - When a group-linked booking is **approved** or **cancelled**, also notify group members in-app.
  - Group members can view a group-linked booking's detail page (`bookingService.getById` allows group members to view the booking!).
  - Inside a Group page, include a **Lịch họp (Meetings)** tab showing upcoming & past bookings for that group, with a quick *"Đặt phòng cho nhóm"* button.
- **Enterprise UI Consistency:**
  - Match the newly refactored flat enterprise design system (`#0F62FE` accent, `#F6F8FA` / `#0D1117` neutral surfaces, 1px hairline borders, Feather icons, zero emoji clutter, Light + Dark mode support, Vietnamese + English i18n).

### Non-Goals
- Voice/video calls, WebRTC screen sharing.
- End-to-end encryption or external cloud storage (S3/GCS) — local disk storage matching existing `uploads/` convention is sufficient.
- Direct 1-to-1 DMs outside groups (users can create a 2-person group if needed).

### Anti-Goals
- Leaking private group messages or documents to non-members via Socket.IO room guessing or static file URLs.
- Breaking existing booking flows when `groupId` is omitted (must remain 100% optional and backward-compatible).

## 4. Data Model (Prisma Schema Changes)

Add to `backend/prisma/schema.prisma`:

- **Enum `GroupRole`**: `owner`, `member`
- **Enum `GroupMessageType`**: `text`, `file`, `system`
- **Extend `NotificationType`**: add `group_meeting_created`, `group_added`
- **Model `Group`** (`@@map("groups")`):
  - `id String @id @default(uuid())`
  - `name String @db.VarChar(100)`
  - `description String? @db.Text`
  - `createdById String @map("created_by_id")`
  - `createdAt DateTime @default(now())`
  - `updatedAt DateTime @updatedAt`
  - Relations: `creator User`, `members GroupMember[]`, `messages GroupMessage[]`, `documents GroupDocument[]`, `bookings Booking[]`, `recurringBookings RecurringBooking[]`
- **Model `GroupMember`** (`@@map("group_members")`):
  - `id String @id @default(uuid())`
  - `groupId String`, `userId String`
  - `role GroupRole @default(member)`
  - `joinedAt DateTime @default(now())`
  - `lastReadAt DateTime @default(now())` (for unread message counts)
  - `@@unique([groupId, userId])`
- **Model `GroupDocument`** (`@@map("group_documents")`):
  - `id String @id @default(uuid())`
  - `groupId String`, `uploadedById String`
  - `originalName String @db.VarChar(255)`
  - `storedName String @db.VarChar(255)`
  - `mimeType String @db.VarChar(120)`
  - `sizeBytes Int`
  - `createdAt DateTime @default(now())`
  - `@@index([groupId, createdAt])`
- **Model `GroupMessage`** (`@@map("group_messages")`):
  - `id String @id @default(uuid())`
  - `groupId String`, `senderId String`
  - `type GroupMessageType @default(text)`
  - `content String @db.Text`
  - `documentId String?` (optional FK to `GroupDocument`, `onDelete: SetNull`)
  - `bookingId String?` (optional FK to `Booking`, `onDelete: SetNull` — for system meeting cards)
  - `isPinned Boolean @default(false)`
  - `createdAt DateTime @default(now())`
  - `@@index([groupId, createdAt])`
- **Extend `Booking` & `RecurringBooking`**:
  - Add `groupId String? @map("group_id")` + optional relation to `Group` (`onDelete: SetNull`).

## 5. Backend Architecture & API Design

### REST Endpoints (`/api/groups`, all protected by `authenticate`)
- `GET /api/groups` — List groups the current user belongs to (with member count, last message preview, unread count).
- `POST /api/groups` — Create a group (`{ name, description?, memberIds?: string[] }`). Creator added as `owner`, optional initial members added & notified (`group_added`).
- `GET /api/groups/users/search?q=...` — Search active users (id, fullName, email, department, avatar) to invite into a group (available to all authenticated users, unlike `/api/users` which is admin-only).
- `GET /api/groups/:id` — Get group details, member list, pinned messages, and upcoming meetings count (member-only).
- `PATCH /api/groups/:id` — Update group name/description (`owner` only).
- `DELETE /api/groups/:id` — Delete group and cleanup stored document files (`owner` or system `admin`).
- `POST /api/groups/:id/members` — Add member(s) by `userIds` (`owner` only). Emits socket event + creates `group_added` notification.
- `PATCH /api/groups/:id/members/:userId` — Update member role (`owner` | `member`, `owner` only).
- `DELETE /api/groups/:id/members/:userId` — Remove member (`owner` removing others, or any member leaving themselves; auto-promotes oldest member if last owner leaves, deletes group if last member leaves).
- `GET /api/groups/:id/messages?cursor=&limit=50` — Paginated message history (member-only) + marks `lastReadAt = now()`.
- `POST /api/groups/:id/messages` — Send a chat message (text or with attached `documentId`), persists to DB and broadcasts `group:message` via Socket.IO.
- `PATCH /api/groups/:id/messages/:msgId/pin` — Toggle `isPinned` (`owner` or message sender). Broadcasts `group:message_updated`.
- `DELETE /api/groups/:id/messages/:msgId` — Delete message (`owner` or message sender). Broadcasts `group:message_deleted`.
- `GET /api/groups/:id/documents` — List group documents (member-only).
- `POST /api/groups/:id/documents` — Upload a document (`multipart/form-data`, field `file`, max 10MB, optional `postToChat=true`). Persists `GroupDocument`, optionally creates `GroupMessage` of type `file`, and broadcasts `group:document_added` (+ `group:message`).
- `GET /api/groups/:id/documents/:docId/download` — Member-gated file download with `Content-Disposition: attachment` and safe filename.
- `DELETE /api/groups/:id/documents/:docId` — Delete document from DB & disk (uploader, `owner`, or `admin`). Broadcasts `group:document_deleted`.
- `GET /api/groups/:id/bookings` — List meetings linked to this group (member-only).

### Socket.IO Server (`backend/src/config/socket.js`)
- Attached to `http.createServer(app)` in `backend/src/server.js`.
- CORS configured matching `app.js`.
- **Auth Middleware:** Verifies JWT from `socket.handshake.auth.token`, checks active user in DB, sets `socket.user = { id, fullName, email, role, avatar }`.
- **Presence Tracking:** In-memory `Map<groupId, Map<userId, Set<socketId>>>` so multiple browser tabs per user work cleanly.
- **Events:**
  - Client → Server:
    - `group:join` (`{ groupId }`) — Verifies membership, joins room `group:${groupId}`, broadcasts updated online user IDs (`group:presence`).
    - `group:leave` (`{ groupId }`) — Leaves room & updates presence.
    - `group:typing` (`{ groupId, isTyping }`) — Broadcasts `group:typing` to others in room.
    - `group:mark_read` (`{ groupId }`) — Updates `GroupMember.lastReadAt`.
  - Server → Client:
    - `group:message` (new message payload)
    - `group:message_updated` (pin toggle)
    - `group:message_deleted` (`{ groupId, messageId }`)
    - `group:document_added` / `group:document_deleted`
    - `group:presence` (`{ groupId, onlineUserIds }`)
    - `group:typing` (`{ groupId, userId, fullName, isTyping }`)
    - `group:members_updated` (`{ groupId }`)

### Infrastructure & Proxy Updates
- `frontend/vite.config.js`: Add `/socket.io` proxy with `ws: true` pointing to `http://localhost:5000`.
- `frontend/nginx.conf`: Add `location /socket.io/` block with `Upgrade` / `Connection "upgrade"` headers and `proxy_http_version 1.1`.
- `backend/src/app.js`: Ensure `uploads/group-docs` is **NOT** served publicly via `express.static('/uploads')` — restrict static `/uploads` to `/uploads/avatars` only so group documents are strictly protected!

## 6. Frontend UX & Components

- **Sidebar Navigation:** Add **"Nhóm" / "Groups"** (`FiUsers`, `/groups`) visible to all roles (`admin`, `approver`, `user`).
- **Groups Workspace Page (`/groups` and `/groups/:groupId`)**:
  - **Left Pane (Group List):** Search filter, *"Tạo nhóm"* button, list of user's groups with member count, last message snippet, and unread count badge.
  - **Right Pane (Active Group Workspace):**
    - Clean enterprise header: Group name, member count + online count dot, *"Tạo cuộc họp"* button (navigates to `/bookings/new?groupId=...`), group settings/edit modal trigger (for `owner`), Leave/Delete action.
    - 4 clean tabs:
      1. **Trò chuyện (Chat):** Pinned messages banner (collapsible), scrollable message feed (text messages, clickable file attachment cards with direct download, interactive system meeting cards linking to `/bookings/:id`), live typing indicator bar, composer with **Attach File** button + send button.
      2. **Tài liệu (Documents):** Upload dropzone/button, search/filter files, clean file table/list showing file icon, name, size, uploader, timestamp, Download & Delete buttons.
      3. **Lịch họp (Meetings):** Group's upcoming & past bookings with status badges, room, time, creator, click to view `/bookings/:id`, plus *"Đặt phòng mới cho nhóm"* CTA.
      4. **Thành viên (Members):** Live online indicator dot per member, role badge (`Trưởng nhóm` / `Thành viên`), *"Thêm thành viên"* search modal (for `owner`), promote/transfer owner & remove buttons.
- **Booking Creation & Detail Integration:**
  - `BookingForm.jsx` & `RecurringForm.jsx`: Add optional **"Nhóm nhận thông báo"** select dropdown (auto-selected when `?groupId=...` is in URL).
  - `BookingDetailPage.jsx`: If `booking.group` exists, show a clean linked-group badge/row with a button to open `/groups/${booking.group.id}`.
- **Notifications UI:** Add icons/labels for `group_meeting_created` and `group_added` in `NotificationDropdown` / `NotificationsPage` and i18n (`vi.json`, `en.json`).

## 7. Security & Builder Decisions

- **Static Upload Lockdown (Security Call):** Existing `app.js` serves all of `/uploads` statically. We will change it to serve `/uploads/avatars` statically only, so `uploads/group-docs` can **only** be downloaded via the authenticated, membership-checked download endpoint.
- **Path Traversal Prevention:** `GroupDocument` downloads resolve paths strictly with `path.basename(doc.storedName)` inside `uploads/group-docs`.
- **MIME & Extension Allowlist:** Enforce both MIME type and safe file extension allowlist in Multer; reject `.exe`, `.sh`, `.html`, `.svg`, `.js`, etc.
- **Socket.IO Authorization:** Every `group:*` event re-checks `GroupMember` membership server-side; never trust client-supplied `senderId`.
- **Message Sanitization & Bounds:** Max 2000 chars per chat message; React renders text safely (no `dangerouslySetInnerHTML`).
- **Database Sync:** Apply schema changes cleanly via `npx prisma db push` and regenerate Prisma Client.
