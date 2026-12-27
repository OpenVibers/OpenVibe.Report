'use strict';

// Read-only production comparison on 2026-12-27. These counters have different coverage.
const day = '2026-12-25';
const rows = [
    { site: 'OpenVibe.Live', network_page_views: 185, server_page_requests: 3578 },
    { site: 'OpenVibe.Video', network_page_views: 149, server_page_requests: 8262 },
    { site: 'OpenVibe.Report', network_page_views: 53, server_page_requests: 1165 },
    { site: 'OpenVibe.Help', network_page_views: 6, server_page_requests: 435 },
].map((row) => ({ ...row, difference: row.network_page_views - row.server_page_requests }));

module.exports = { day, rows };
