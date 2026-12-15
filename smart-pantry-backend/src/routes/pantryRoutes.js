const express = require('express');
const router = express.Router();
const multer = require('multer');
const pantryController = require('../controllers/pantryController');

// Magic-byte signatures for the four allowed image types.
// file.mimetype is client-controlled and cannot be trusted as a security control.
const MAGIC_BYTES = [
  { type: 'PNG',  check: (b) => b[0]===0x89 && b[1]===0x50 && b[2]===0x4E && b[3]===0x47 },
  { type: 'JPEG', check: (b) => b[0]===0xFF && b[1]===0xD8 && b[2]===0xFF },
  { type: 'WebP', check: (b) => b[0]===0x52 && b[1]===0x49 && b[2]===0x46 && b[3]===0x46 &&
                                b[8]===0x57 && b[9]===0x45 && b[10]===0x42 && b[11]===0x50 },
];

function isAllowedImage(buffer) {
  if (!buffer || buffer.length < 12) return false;
  return MAGIC_BYTES.some(({ check }) => check(buffer));
}

// First-pass MIME filter (cheap, pre-buffer). Not the security boundary — magic bytes are.
const ALLOWED_MIME_TYPES = ['image/png', 'image/jpg', 'image/jpeg', 'image/webp'];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB max
  fileFilter: (req, file, cb) => {
    if (ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only PNG, JPG, JPEG, and WEBP images are allowed'));
    }
  },
});

// Post-upload magic-bytes validation middleware
function validateImageBytes(req, res, next) {
  if (!req.file) return next();
  if (!isAllowedImage(req.file.buffer)) {
    return res.status(400).json({
      status: 400,
      error: 'Bad Request',
      message: 'File content does not match an allowed image type (PNG, JPG, WebP)',
    });
  }
  next();
}

// ── CRUD Routes ──
router.get('/',          pantryController.getAllItems);
router.get('/low-stock', pantryController.getLowStockItems);
router.get('/expiring',  pantryController.getExpiringItems);
router.get('/:id',       pantryController.getItemById);
router.post('/',         pantryController.addItem);
router.put('/:id',       pantryController.updateItem);
router.delete('/:id',    pantryController.deleteItem);

// ── Upload Routes ──
router.post('/upload/text',  pantryController.uploadTextList);
router.post('/upload/image', upload.single('image'), validateImageBytes, pantryController.uploadImage);

module.exports = router;