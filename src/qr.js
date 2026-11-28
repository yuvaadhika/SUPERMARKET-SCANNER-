const path = require('node:path');
const fs = require('node:fs');
const QRCode = require('qrcode');
const PDFDocument = require('pdfkit');
const config = require('./config');

/**
 * Generate QR code PNG buffer encoding ONLY the Employee ID.
 */
async function generateQrBuffer(empId) {
  const cleanId = String(empId || '').trim().toUpperCase();
  if (!cleanId) throw new Error('Employee ID is required for QR generation.');
  return QRCode.toBuffer(cleanId, {
    type: 'png',
    width: 360,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
}

/**
 * Save QR code PNG to uploads/qrcodes/<emp_id>.png
 */
async function saveQrFile(empId) {
  const cleanId = String(empId || '').trim().toUpperCase();
  const buffer = await generateQrBuffer(cleanId);
  const filePath = path.join(config.QR_DIR, `${cleanId}.png`);
  fs.writeFileSync(filePath, buffer);
  return filePath;
}

/**
 * Generate a printable CR-80/pocket PDF Staff ID Card with Supermarket header,
 * staff photo (or initials badge), Name, Employee ID, Designation, Duty Hours, and QR Code.
 */
async function generateIdCardPdfBuffer(staff, supermarketName = 'SmartMart Supermarket') {
  const qrBuf = await generateQrBuffer(staff.emp_id);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: [270, 420], // Clean portrait ID card (approx 3.75" x 5.83" crisp card)
      margin: 0,
    });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Card outer background
    doc.rect(0, 0, 270, 420).fill('#ffffff');

    // Top royal blue header band
    doc.rect(0, 0, 270, 82).fill('#1d4ed8');
    doc.rect(0, 78, 270, 4).fill('#60a5fa');

    doc
      .fillColor('#ffffff')
      .font('Helvetica-Bold')
      .fontSize(13)
      .text(supermarketName.toUpperCase(), 14, 20, { width: 242, align: 'center' });
    doc
      .fillColor('#dbeafe')
      .font('Helvetica')
      .fontSize(8.5)
      .text('STAFF IDENTITY & ATTENDANCE CARD', 14, 42, { width: 242, align: 'center' });

    // Photo box or initials avatar
    const photoX = 95;
    const photoY = 94;
    const photoSize = 80;

    let drewPhoto = false;
    if (staff.photo_path) {
      const relPhoto = String(staff.photo_path).replace(/^[/\\]+/, '');
      const absPhoto = path.join(config.ROOT_DIR, relPhoto);
      if (fs.existsSync(absPhoto)) {
        try {
          doc.save();
          doc.roundedRect(photoX, photoY, photoSize, photoSize, 10).clip();
          doc.image(absPhoto, photoX, photoY, {
            fit: [photoSize, photoSize],
            align: 'center',
            valign: 'center',
          });
          doc.restore();
          doc
            .roundedRect(photoX, photoY, photoSize, photoSize, 10)
            .lineWidth(2)
            .stroke('#2563eb');
          drewPhoto = true;
        } catch {
          drewPhoto = false;
        }
      }
    }

    if (!drewPhoto) {
      doc.roundedRect(photoX, photoY, photoSize, photoSize, 10).fill('#eff6ff');
      doc
        .roundedRect(photoX, photoY, photoSize, photoSize, 10)
        .lineWidth(2)
        .stroke('#2563eb');
      const initials = String(staff.full_name || 'SM')
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0].toUpperCase())
        .join('');
      doc
        .fillColor('#1d4ed8')
        .font('Helvetica-Bold')
        .fontSize(26)
        .text(initials || 'SM', photoX, photoY + 25, { width: photoSize, align: 'center' });
    }

    // Staff Name, ID, Designation
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(14)
      .text(staff.full_name, 16, 184, { width: 238, align: 'center' });

    doc
      .fillColor('#1d4ed8')
      .font('Helvetica-Bold')
      .fontSize(10.5)
      .text(staff.designation, 16, 204, { width: 238, align: 'center' });

    // Employee ID pill
    doc.roundedRect(65, 224, 140, 22, 11).fill('#eff6ff');
    doc
      .fillColor('#1e40af')
      .font('Helvetica-Bold')
      .fontSize(10.5)
      .text(`ID: ${staff.emp_id}`, 65, 230, { width: 140, align: 'center' });

    // Duty time info
    doc
      .fillColor('#475569')
      .font('Helvetica')
      .fontSize(8.5)
      .text(`Duty Shift: ${staff.duty_start} - ${staff.duty_end}`, 16, 254, {
        width: 238,
        align: 'center',
      });

    // QR Code centered
    const qrSize = 112;
    const qrX = (270 - qrSize) / 2;
    const qrY = 272;
    doc.roundedRect(qrX - 6, qrY - 6, qrSize + 12, qrSize + 12, 8).lineWidth(1).stroke('#cbd5e1');
    doc.image(qrBuf, qrX, qrY, { width: qrSize, height: qrSize });

    // Footer instruction
    doc.rect(0, 396, 270, 24).fill('#f1f5f9');
    doc
      .fillColor('#475569')
      .font('Helvetica')
      .fontSize(7.5)
      .text('Scan this QR code at counter for IN / OUT attendance', 10, 404, {
        width: 250,
        align: 'center',
      });

    doc.end();
  });
}

module.exports = {
  generateQrBuffer,
  saveQrFile,
  generateIdCardPdfBuffer,
};
