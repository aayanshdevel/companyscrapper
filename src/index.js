require('dotenv').config();
const express = require('express');
const { runLinkedInScraper } = require('./linkedinBot');
const { sendOutreachEmails } = require('./mailer');
const { saveLeads, getUncontactedLeads, markLeadContacted } = require('./utils/storage');

async function executeWorkflow(options = {}) {
  const isDryRun = options.dryRun ?? (process.env.DRY_RUN === 'true');
  console.log('====================================================');
  console.log('🚀 Starting API C2C LinkedIn Automation Pipeline');
  console.log(`📌 Mode: ${isDryRun ? 'DRY RUN (No real emails sent)' : 'LIVE OUTREACH'}`);
  console.log('====================================================\n');

  try {
    // Step 1-4: Auto-login, Search with 24h & US filters, Extract recruiter details via API + DOM
    const extractedLeads = await runLinkedInScraper({
      keywords: options.keywords || process.env.SEARCH_KEYWORDS,
      location: options.location || process.env.LOCATION_FILTER || 'United States',
      maxScrolls: Number(options.maxScrolls || process.env.MAX_SCROLLS || 8),
    });

    console.log(`\n✅ Extracted ${extractedLeads.length} unique recruiter lead(s) with valid emails.`);

    // Save extracted leads to JSON and CSV
    await saveLeads(extractedLeads);

    // Step 5: Send emails to extracted recruiter email IDs using template
    const pendingLeads = getUncontactedLeads(extractedLeads);
    console.log(`📧 Preparing outreach for ${pendingLeads.length} uncontacted recruiter(s)...`);

    const emailResults = await sendOutreachEmails(pendingLeads, { dryRun: isDryRun });

    for (const res of emailResults) {
      if (res.sent && !isDryRun) {
        markLeadContacted(res.email);
      }
    }

    console.log('\n🎉 Workflow execution completed successfully!');
    return {
      status: 'success',
      totalExtracted: extractedLeads.length,
      emailsProcessed: emailResults.length,
      leads: extractedLeads,
    };
  } catch (error) {
    console.error('❌ Workflow Error:', error.message);
    throw error;
  }
}

// Check CLI flags
const args = process.argv.slice(2);
if (args.includes('--server')) {
  const app = express();
  app.use(express.json());

  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', service: 'API C2C Automation' });
  });

  app.post('/api/c2c/run', async (req, res) => {
    try {
      const result = await executeWorkflow({
        keywords: req.body.keywords,
        location: req.body.location,
        maxScrolls: req.body.maxScrolls,
        dryRun: req.body.dryRun,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ status: 'error', message: err.message });
    }
  });

  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`🌐 API Server listening on http://localhost:${PORT}`);
    console.log(`👉 POST http://localhost:${PORT}/api/c2c/run to trigger the C2C pipeline via API`);
  });
} else {
  const forceDryRun = args.includes('--dry-run') ? true : undefined;
  executeWorkflow({ dryRun: forceDryRun }).catch(() => process.exit(1));
}
