import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

export interface CertificateData {
  number: string;
  name: string;
  course: string;
  score: number;
  issuedAt: Date;
  verifyUrl: string;
}

export function certDir(): string {
  return process.env.CERT_DIR ?? './certs';
}

export async function generateCertificatePdf(dir: string, data: CertificateData): Promise<string> {
  await fs.promises.mkdir(dir, { recursive: true });
  const finalPath = path.join(dir, `${data.number}.pdf`);
  // Write to a temp file, then rename, so a reader never sees a half-written PDF.
  const tmpPath = `${finalPath}.${randomUUID()}.tmp`;
  const qr = await QRCode.toBuffer(data.verifyUrl, { width: 220, margin: 1 });

  await new Promise<void>((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 50 });
    const stream = fs.createWriteStream(tmpPath);
    stream.on('finish', () => resolve());
    stream.on('error', reject);
    doc.on('error', reject);
    doc.pipe(stream);

    const w = doc.page.width;
    const center = (text: string, y: number, size: number) => {
      doc.fontSize(size).text(text, 0, y, { align: 'center', width: w });
    };

    doc.rect(30, 30, w - 60, doc.page.height - 60).lineWidth(2).stroke();
    center('PRAGATI SKILLS MISSION', 80, 14);
    center('Certificate of Completion', 110, 34);
    center('This is to certify that', 190, 14);
    center(data.name, 215, 30);
    center('has successfully completed the course', 270, 14);
    center(data.course, 295, 22);
    center(`Score: ${data.score}/100`, 340, 12);

    doc.fontSize(11).text(`Certificate No: ${data.number}`, 60, 440, { width: 560 });
    doc.text(`Issued: ${data.issuedAt.toISOString().slice(0, 10)}`, 60, 460, { width: 560 });
    doc.text(`Verify: ${data.verifyUrl}`, 60, 480, { width: 560 });
    doc.image(qr, w - 60 - 110, 420, { width: 110 });
    doc.end();
  });

  await fs.promises.rename(tmpPath, finalPath);
  return finalPath;
}