BERSERK MARKET — REQUEST INTEGRITY / HTTPS HARDENING (STAGE 2)

FILES
- patch-berserk-request-integrity-https.js

INSTALL
1. Stop the Berserk Market server (Ctrl+C in the server CMD window).
2. Copy the JS patch into the project folder beside server.js and app.js.
3. Run from that folder:
   node patch-berserk-request-integrity-https.js
4. If it reports SUCCESS, run:
   node --check server.js && node --check app.js
5. Only if both syntax checks pass, start:
   node server.js

WHAT IT CHANGES
- Adds SHA-256 of the exact API request body to the existing ECDSA device-key proof.
- Signs and verifies HTTP method, request URL, timestamp, nonce, Content-Type and body hash.
- Buffers the authenticated request body once so the verifier and existing JSON/form parsers use the same bytes.
- In production (NODE_ENV=production), rejects HTTP requests and adds HSTS on HTTPS requests.
- Trusts X-Forwarded-Proto only when the immediate proxy IP is in TRUSTED_PROXY_IPS.
- Adds a Content-Security-Policy-Report-Only policy for compatibility auditing.
- Prints potentially risky DOM/code sink locations from app.js and index.html.

PROXY CONFIGURATION
If production runs behind a TLS reverse proxy, set TRUSTED_PROXY_IPS to the exact IP(s)
of the proxy that connects to Node, comma-separated. Example only:
TRUSTED_PROXY_IPS=127.0.0.1,::1
Do not use that example unless those are actually the proxy's source IPs.
Without a matching trusted proxy IP, production mode rejects the request as non-HTTPS.

IMPORTANT XSS LIMITATION
CSP is REPORT-ONLY in this patch. It does not block scripts yet; it exposes compatibility
violations without risking a broken site. The app.js and index.html DOM sinks must be reviewed
and corrected contextually before switching to an enforced strict CSP. This patch is not a
claim that every possible XSS issue has been fixed.

SAFETY
- The patch creates timestamped backups of server.js and app.js before writing them.
- It does not modify the database or revoke sessions.
- If the patch refuses to install, it makes no changes. Send the error text; do not keep
  trying alternate scripts or manually edit the files.
- Do not share .env, cookies, passwords, private keys or API credentials.
