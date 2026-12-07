const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');

// Resolves correctly both in VS Code (Node) and when packaged as a standalone .exe
const BASE_DIR = process.pkg ? path.dirname(process.execPath) : path.join(__dirname, '..');

function createTransporter() {
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: Number(process.env.SMTP_PORT || 587),
    secure: false,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });
}

/**
 * Loads previously contacted recruiter emails from data/contacted_emails.json
 * so repeat runs skip already-contacted recruiters and only export new ones.
 */
function loadContactedEmails() {
  const contactedPath = path.join(BASE_DIR, 'data', 'contacted_emails.json');
  if (!fs.existsSync(contactedPath)) return new Set();

  try {
    const raw = JSON.parse(fs.readFileSync(contactedPath, 'utf-8'));
    const list = Array.isArray(raw) ? raw : Object.keys(raw);
    return new Set(list.map((e) => String(e).toLowerCase().trim()));
  } catch (_) {
    return new Set();
  }
}

/**
 * Resolves the resume path and extracts a clean filename (stripping Windows D:\... prefixes)
 * so Gmail displays only the PDF filename.
 */
function resolveResumeAttachment() {
  const rawEnvPath = (process.env.CANDIDATE_RESUME_PATH || '').trim().replace(/^["']|["']$/g, '');
  let resolvedPath =
    rawEnvPath ||
    path.join(
      BASE_DIR,
      'data',
      'Mohsin_Patel_Syed_Resume_SQL_Business_Analyst__li_activity_7520514186741960704.pdf'
    );

  if (!fs.existsSync(resolvedPath) && !path.isAbsolute(resolvedPath)) {
    const fallbackFromBase = path.join(BASE_DIR, resolvedPath);
    if (fs.existsSync(fallbackFromBase)) {
      resolvedPath = fallbackFromBase;
    }
  }

  const filename = path.basename(resolvedPath.replace(/\\/g, '/'));
  const exists = Boolean(resolvedPath && fs.existsSync(resolvedPath));

  return { exists, path: resolvedPath, filename };
}

/**
 * Overwrites the export files with ONLY the leads emailed in the current run,
 * formatted for direct Ctrl+A -> Ctrl+C -> Ctrl+V pasting into Google Sheets.
 */
function saveLinksForGoogleSheet(leads = []) {
  const outputDir = path.join(BASE_DIR, 'data');
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const rows = leads.map((lead) => ({
    email: (lead.email || '').trim(),
    link: (lead.postUrl || lead.profileUrl || '').trim(),
  }));

  // 1. Two-column Tab-Separated file (Email [TAB] LinkedIn Link)
  // Pasting into the next empty Email cell puts Email in Column A and Link in Column B, row-by-row beneath.
  const tsvLines = rows.map((r) => `${r.email}\t${r.link}`);
  const tsvPath = path.join(outputDir, 'google_sheet_paste.tsv');
  fs.writeFileSync(tsvPath, tsvLines.join('\n'), 'utf-8');

  // 2. Single-column LinkedIn links only (one URL per line -> pastes straight down one column)
  const linksOnly = rows.map((r) => r.link).filter(Boolean);
  const linksPath = path.join(outputDir, 'linkedin_links_only.txt');
  fs.writeFileSync(linksPath, linksOnly.join('\n'), 'utf-8');

  // 3. Single-column Emails only (one email per line -> pastes straight down one column)
  const emailsOnly = rows.map((r) => r.email).filter(Boolean);
  const emailsPath = path.join(outputDir, 'emails_only.txt');
  fs.writeFileSync(emailsPath, emailsOnly.join('\n'), 'utf-8');

  console.log(`📋 Saved ${rows.length} newly emailed rows for Google Sheets copy-paste:`);
  console.log(`   👉 Two-column (Email + Link): ${tsvPath}`);
  console.log(`   👉 Links column only:         ${linksPath}`);
  console.log(`   👉 Emails column only:        ${emailsPath}`);
}

function buildSubmissionText(lead) {
  const recruiterName = lead.recruiterName || 'Hiring Manager';
  const role = lead.role || 'SQL / Business Analyst';
  const postUrl = lead.postUrl || '';
  const snippet = lead.snippet || '';

  let body = `Dear ${recruiterName},

I came across your posting for a ${role} position and am writing to express my strong interest. The role aligns closely with my background, and I would welcome the opportunity to be considered.

Please find my submission details below for your review:

--- SUBMISSION DETAILS ---
- Candidate Name: Mohsin Patel Syed
- Applied Role: ${role}
- Total Experience: 3+ years
- Phone / Contact: +1 (561) 817-1855
- Email Address: iam.mohsin7781@gmail.com
- Current Location: Fort Lauderdale, FL
- Relocation: Open for relocation
- Work Authorization: H1B / GC EAD
- Availability: Immediate
- Rate / Compensation: Open / As per market rate
- LinkedIn Profile: https://www.linkedin.com/in/mohsinfo/

I have attached my updated resume for your review. Are you available for a brief call sometime this week to discuss this position? Thank you for your time and consideration; I look forward to hearing from you.

Best regards,

Mohsin Patel Syed
Phone: +1 (561) 817-1855 | Email: iam.mohsin7781@gmail.com
LinkedIn: https://www.linkedin.com/in/mohsinfo/`;

  if (snippet || postUrl) {
    body += `\n\n-----------------------------------------`;
    if (snippet) {
      body += `\nReferenced Job Description / Snippet:\n${snippet}`;
    }
    if (postUrl) {
      body += `\n\nRole Reference:\n- LinkedIn Post URL: ${postUrl}`;
    }
  }

  return body;
}

async function sendOutreachEmails(leads = [], { dryRun = true } = {}) {
  const contactedSet = loadContactedEmails();
  const resume = resolveResumeAttachment();

  if (resume.exists) {
    console.log(`📎 Attachment verified: "${resume.filename}" (${resume.path})`);
  } else {
    console.log(`⚠️ Resume attachment NOT found at: ${resume.path}`);
  }

  const results = [];
  const exportedLeads = [];
  const delayMs = Number(process.env.EMAIL_DELAY_MS || 5000);
  let transporter = null;

  if (!dryRun) {
    if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
      throw new Error('Missing SMTP_USER or SMTP_PASS in .env while DRY_RUN=false.');
    }
    transporter = createTransporter();
  }

  for (const lead of leads) {
    const cleanEmail = (lead.email || '').toLowerCase().trim();
    if (!cleanEmail || contactedSet.has(cleanEmail)) {
      continue;
    }

    const role = lead.role || 'SQL / Business Analyst';
    const subject = `Application for ${role} - Mohsin Patel Syed`;
    const textBody = buildSubmissionText(lead);

    if (dryRun) {
      console.log(
        `🧪 [DRY-RUN] Would send email to: ${lead.email} (${lead.recruiterName || 'Hiring Manager'}) | Attachment: ${
          resume.exists ? resume.filename : 'NONE'
        }`
      );
      results.push({ email: lead.email, sent: true, mode: 'dry-run' });
      exportedLeads.push(lead);
      continue;
    }

    try {
      const mailOptions = {
        from: `"Mohsin Patel Syed" <${process.env.SMTP_USER}>`,
        to: lead.email,
        subject,
        text: textBody,
      };

      if (resume.exists) {
        mailOptions.attachments = [
          {
            filename: resume.filename,
            path: resume.path,
            contentType: 'application/pdf',
          },
        ];
      }

      const info = await transporter.sendMail(mailOptions);
      console.log(`✅ Sent email to ${lead.email} | MessageID: ${info.messageId}`);
      results.push({ email: lead.email, sent: true, messageId: info.messageId });
      exportedLeads.push(lead);

      await new Promise((r) => setTimeout(r, delayMs));
    } catch (err) {
      console.error(`❌ Failed to email ${lead.email}:`, err.message);
      results.push({ email: lead.email, sent: false, error: err.message });
    }
  }

  // Overwrites the 3 files with ONLY the leads emailed during this run
  saveLinksForGoogleSheet(exportedLeads);

  return results;
}

module.exports = {
  sendOutreachEmails,
  saveLinksForGoogleSheet,
};