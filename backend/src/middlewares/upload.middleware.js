const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const ApiError = require('../utils/ApiError');

// Tạo thư mục lưu trữ nếu chưa tồn tại
const uploadDir = path.join(__dirname, '../../uploads/avatars');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const GROUP_DOCS_DIR = path.join(__dirname, '../../uploads/group-docs');
if (!fs.existsSync(GROUP_DOCS_DIR)) {
  fs.mkdirSync(GROUP_DOCS_DIR, { recursive: true });
}

const ALLOWED_GROUP_DOC_MIMES = {
  '.pdf': ['application/pdf'],
  '.doc': ['application/msword'],
  '.docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  '.xls': ['application/vnd.ms-excel'],
  '.xlsx': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  '.ppt': ['application/vnd.ms-powerpoint'],
  '.pptx': ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  '.png': ['image/png'],
  '.jpg': ['image/jpeg', 'image/jpg'],
  '.jpeg': ['image/jpeg', 'image/jpg'],
  '.webp': ['image/webp'],
  '.txt': ['text/plain'],
  '.md': ['text/markdown', 'text/x-markdown', 'text/plain'],
  '.csv': ['text/csv', 'application/csv', 'application/vnd.ms-excel', 'text/plain'],
  '.zip': ['application/zip', 'application/x-zip-compressed', 'multipart/x-zip'],
};

/**
 * Validate a group document upload by checking both extension and MIME type
 * against the strict allowlist (rejects double extensions, null bytes,
 * dangerous executable/script/markup types, and MIME mismatches).
 * @param {string} originalname
 * @param {string} mimetype
 * @returns {boolean}
 */
function isAllowedGroupDocument(originalname, mimetype) {
  if (typeof originalname !== 'string' || typeof mimetype !== 'string') {
    return false;
  }
  if (originalname.includes('\0')) {
    return false;
  }

  const baseName = path.basename(originalname).trim();
  const ext = path.extname(baseName).toLowerCase();
  if (!ext || !Object.prototype.hasOwnProperty.call(ALLOWED_GROUP_DOC_MIMES, ext)) {
    return false;
  }

  const normalizedMime = mimetype.toLowerCase().split(';')[0].trim();
  if (!normalizedMime) {
    return false;
  }

  return ALLOWED_GROUP_DOC_MIMES[ext].includes(normalizedMime);
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, `avatar-${req.user.id}-${uniqueSuffix}${path.extname(file.originalname)}`);
  }
});

const fileFilter = (req, file, cb) => {
  const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
  if (allowedTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(ApiError.badRequest('Định dạng file không hợp lệ. Chỉ chấp nhận ảnh JPEG, JPG, PNG, WEBP.'));
  }
};

const uploadAvatar = multer({
  storage,
  fileFilter,
  limits: { fileSize: 2 * 1024 * 1024 } // Giới hạn 2MB
});

const groupDocStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    if (!fs.existsSync(GROUP_DOCS_DIR)) {
      fs.mkdirSync(GROUP_DOCS_DIR, { recursive: true });
    }
    cb(null, GROUP_DOCS_DIR);
  },
  filename: (req, file, cb) => {
    const baseName = path.basename(file.originalname || '').trim();
    const ext = path.extname(baseName).toLowerCase();
    const safeExt = Object.prototype.hasOwnProperty.call(ALLOWED_GROUP_DOC_MIMES, ext) ? ext : '';
    const randomPart = crypto.randomBytes(8).toString('hex');
    cb(null, `doc-${Date.now()}-${randomPart}${safeExt}`);
  }
});

const groupDocFileFilter = (req, file, cb) => {
  if (isAllowedGroupDocument(file.originalname, file.mimetype)) {
    cb(null, true);
  } else {
    cb(
      ApiError.badRequest(
        'Định dạng tệp không hợp lệ. Chỉ chấp nhận: PDF, DOC, DOCX, XLS, XLSX, PPT, PPTX, PNG, JPG, JPEG, WEBP, TXT, MD, CSV, ZIP.'
      )
    );
  }
};

const uploadGroupDocument = multer({
  storage: groupDocStorage,
  fileFilter: groupDocFileFilter,
  limits: { fileSize: 10 * 1024 * 1024 } // Giới hạn 10MB
});

module.exports = { uploadAvatar, uploadGroupDocument, GROUP_DOCS_DIR, isAllowedGroupDocument };
