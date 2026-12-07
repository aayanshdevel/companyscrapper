const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '../../data');
const LEADS_JSON_PATH = path.join(DATA_DIR, 'extracted_recruiters.json');
const LEADS_CSV_PATH = path.join(DATA_DIR, 'extracted_recruiters.csv');
const CONTACTED_PATH = path.join(DATA_DIR, 'contacted_emails.json');

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

async function saveLeads(newLeads) {
  ensureDataDir();
  let existing = [];
  if (fs.existsSync(LEADS_JSON_PATH)) {
    try {
      existing = JSON.parse(fs.readFileSync(LEADS_JSON_PATH, 'utf-8'));
    } catch (_) {
      existing = [];
    }
  }

  const map = new Map();
  [...existing, ...newLeads].forEach((lead) => map.set(lead.email, lead));
  const merged = Array.from(map.values());

  // Save JSON
  fs.writeFileSync(LEADS_JSON_PATH, JSON.stringify(merged, null, 2), 'utf-8');

  // Save CSV
  const headers = ['Email', 'Recruiter Name', 'Headline', 'Matched Keywords', 'Profile URL', 'Post URL', 'Extracted At'];
  const rows = merged.map((l) => [
    `"${(l.email || '').replace(/"/g, '""')}"`,
    `"${(l.recruiterName || '').replace(/"/g, '""')}"`,
    `"${(l.recruiterHeadline || '').replace(/"/g, '""')}"`,
    `"${((l.matchedKeywords || []).join('; ')).replace(/"/g, '""')}"`,
    `"${(l.profileUrl || '').replace(/"/g, '""')}"`,
    `"${(l.postUrl || '').replace(/"/g, '""')}"`,
    `"${(l.extractedAt || '').replace(/"/g, '""')}"`,
  ]);

  const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
  fs.writeFileSync(LEADS_CSV_PATH, csvContent, 'utf-8');

  console.log(`💾 Saved ${merged.length} total lead(s) to data/extracted_recruiters.json & .csv`);
}

function getContactedSet() {
  ensureDataDir();
  if (!fs.existsSync(CONTACTED_PATH)) return new Set();
  try {
    const arr = JSON.parse(fs.readFileSync(CONTACTED_PATH, 'utf-8'));
    return new Set(arr);
  } catch (_) {
    return new Set();
  }
}

function getUncontactedLeads(leads) {
  const contacted = getContactedSet();
  return leads.filter((l) => !contacted.has(l.email));
}

function markLeadContacted(email) {
  const contacted = getContactedSet();
  contacted.add(email);
  fs.writeFileSync(CONTACTED_PATH, JSON.stringify([...contacted], null, 2), 'utf-8');
}

module.exports = {
  saveLeads,
  getUncontactedLeads,
  markLeadContacted,
};
