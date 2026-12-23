# Edge, IoT and video security for GC-HUB (edge-to-cloud video analytics at a mining site), as of December 2026

Scope note: research done 2026-12-04 with about 19 search/fetch calls. Several primary documents (IEC 62443 parts, ETSI EN 303 645 V3.1.3 full text, MQTT 5 Section 5 body) could not be read in full; where a claim comes from a secondary source it is marked. Items with no source are only in Inferences or Gaps.

## 1. MQTT 5 security best practice (TLS, mTLS vs passwords/tokens, topic ACLs, broker hardening, replay)

### Takeaway
The MQTT 5 standard leaves security to implementations but says clients and servers SHOULD offer authentication, authorization and secure transport. All major brokers (Mosquitto, EMQX, Azure Event Grid MQTT) support per-device X.509 mutual TLS with identity mapped from the certificate into topic ACLs, which is the strongest common pattern for edge devices.

### Cited Findings
- MQTT 5.0 Section 1.6: "MQTT Client and Server implementations SHOULD offer Authentication, Authorization and secure communication options"; applications handling sensitive data "are strongly advised to use these security capabilities." — [OASIS MQTT 5.0](https://docs.oasis-open.org/mqtt/mqtt/v5.0/os/mqtt-v5.0-os.html)
- MQTT 5.0 Section 5 (non-normative) covers: 5.4.1 authentication of clients by the server, 5.4.2 authorization, 5.4.3 authentication of the server by the client, 5.4.4 integrity of application messages and control packets, 5.4.5 privacy, 5.4.6 non-repudiation, 5.4.7 detecting compromise of clients and servers, 5.4.8 detecting abnormal behaviours, 5.4.11 SOCKS, 5.4.12 security profiles (clear, secured network, secured transport, industry-specific). — [OASIS MQTT 5.0 TOC](https://docs.oasis-open.org/mqtt/mqtt/v5.0/os/mqtt-v5.0-os.html)
- MQTT 5.0 has an AUTH packet (enhanced authentication, challenge/response) in addition to username/password. — [OASIS MQTT 5.0](https://docs.oasis-open.org/mqtt/mqtt/v5.0/os/mqtt-v5.0-os.html)
- EMQX: mTLS requires both client and server to authenticate each other's certificates and keeps uncertified devices from connecting; the certificate CN can be mapped to username and used as the basis for ACL rules. — [EMQX Cloud mTLS best practices](https://docs.emqx.com/en/cloud/latest/deployments/mtls_best_practices.html)
- EMQX security checklist: if certificate fields are mapped to username or client ID, the listener must enforce mTLS (`verify = verify_peer`, `fail_if_no_peer_cert = true`) with a CA bundle you control; protect config, ACL files, certificates and private keys with strict file permissions and secret management; certificates/ACL files outside the data directory need separate backup. — [EMQX Security Checklist](https://docs.emqx.com/en/emqx/latest/access-control/security-checklist.html)
- EMQX: a configured superuser is not subject to ACL restrictions (common reason ACLs "do not work"). — [EMQX auth troubleshooting](https://github.com/emqx/blog/blob/main/en/202307/emqx-mqtt-broker-authentication-troubleshooting.md)
- Mosquitto 2.0+: "you must choose your authentication options explicitly before clients can connect"; earlier versions allowed unauthenticated clients by default. Options: password files (`password_file`, `mosquitto_passwd`), plugins (dynamic security, 2.0+), anonymous (`allow_anonymous true`); `per_listener_settings true` for per-listener auth. Recommendations: add access control per topic; avoid passwords on the command line; if anonymous is allowed, give it fewer rights (read-only) via dynamic security. — [Mosquitto authentication methods](https://mosquitto.org/documentation/authentication-methods/)
- Azure Event Grid MQTT broker: supports X.509 client authentication (thumbprint match or CA certificate chain); every client needs a client-registry entry before it can connect; access is granted by client groups + topic spaces + permission bindings (publish/subscribe); topic spaces use topic templates with wildcards and variables (up to 10 templates per topic space). — [Azure client certificate authentication](https://learn.microsoft.com/azure/event-grid/mqtt-client-certificate-authentication); [Azure topic spaces](https://learn.microsoft.com/azure/event-grid/mqtt-topic-spaces); [Azure MQTT overview](https://learn.microsoft.com/azure/event-grid/mqtt-overview)
- OWASP IoT Top 10 (2018, latest edition): I1 Weak, guessable or hardcoded passwords ("Use of easily bruteforced, publicly available, or unchangeable credentials, including backdoors in firmware or client software"); I4 Lack of secure update mechanism (includes anti-rollback). — [OWASP Internet of Things Project](https://owasp.org/www-project-internet-of-things/); [SANS ISC diary](https://isc.sans.edu/diary/24468)
- ETSI EN 303 645 V3.1.3 (2024-09) "Baseline Requirements" has 13 provision areas; 5.1 no universal default passwords (unique passwords must be randomized), 5.3 keep software updated (updateable components, secure installation, automatic updates, timely security updates, verify authenticity and integrity of updates). Numbering taken from secondary mappings, not the V3.1.3 text. — [iTeh catalog V3.1.3](https://standards.iteh.ai/catalog/standards/sist/a9cbdb8b-3e14-4178-af7a-ded023baefe1/sist-en-303-645-v3-1-3-2024); [METI IoT reference mapping](https://www.meti.go.jp/policy/netsecurity/IoT_Reference.pdf); [ETSI EN 303 645 V2.1.1](https://orrick.com/-/media/public/files/insights/2024/en_303645v020101p.pdf)
- Pentest Partners: EN 303 645 assessments most often fail on secure storage, secure communications, default credentials, input validation, software updates and exposed attack surface. — [Pentest Partners](https://www.pentestpartners.com/security-blog/en-303-645-is-the-baseline-not-the-finish-line-for-iot-security/)
- NIST IR 8259A (May 2020) defines the IoT device cybersecurity capability core baseline (device identification, configuration, data protection, logical access to interfaces, software update, cybersecurity state awareness — list per NIST; counts "6 capabilities/22 elements" only from a third party). Companion NIST IR 8259 covers manufacturer activities. — [NIST IR 8259A](https://csrc.nist.gov/pubs/ir/8259/a/final); [NIST publication page](https://www.nist.gov/publications/iot-device-cybersecurity-capability-core-baseline)

### Inferences
- Recommended pattern for GC-HUB: one X.509 certificate per edge device (client ID = cert CN = point ID, e.g. `edge-P-03`); broker enforces `verify_peer` + `fail_if_no_peer_cert`; ACL template `gchub/v0/points/{certCN}/#` so a device can publish only its own point topics and subscribe only to its own config/release topics; no superuser accounts used by devices; TLS 1.2 minimum, 1.3 preferred.
- Replay/integrity at application level: TLS protects only the hop; because the contract crosses brokers and HTTPS, include in each message a monotonic sequence number, message ID, timestamp and a signature or HMAC over the payload, and reject stale/duplicate IDs in the cloud. (MQTT 5 Section 5.4.4/5.4.6 discuss integrity and non-repudiation but the text was not read in full.)
- Detecting abnormal behaviour (5.4.8): alert on a device publishing outside its topic tree, reconnect storms, heartbeat gaps, unusual message rates.

### Gaps
- Exact MQTT 5 Section 5 text (threat list, replay and client-ID spoofing guidance) not retrieved; fetch truncated.
- No source found on certificate rotation procedures for EMQX/Mosquitto (overlapping CA trust, re-issuance, CRL/OCSP support); Azure IoT Hub/DPS rotation not researched.
- HiveMQ guide not fetched.

## 2. Device identity, provisioning, secure boot, signed software/model updates, rollback protection

### Takeaway
Use a TUF/Uptane-style update framework for edge software and AI models, with signed metadata and separate roles; sign models with OpenSSF Model Signing (Sigstore model-transparency) and verify on device before every load. Anti-rollback is an explicit OWASP IoT expectation.

### Cited Findings
- Uptane uses two metadata sources (Image repository and Director) that must agree; the Director selects which valid targets a given device installs; a primary ECU verifies and distributes Uptane metadata. — [HERE OTA Connect: Uptane](https://docs.ota.here.com/ota-client/2020.6/uptane.html)
- Google recommends Sigstore signing as the default for ML models; model-transparency CLI signs and verifies models and records signing events in Sigstore's append-only transparency log (v1.0). — [Sigstore blog: model-transparency v1.0](https://blog.sigstore.dev/model-transparency-v1.0); [Google Security blog](https://blog.google/security/taming-wild-west-of-ml-practical-mode/)
- The signature format is standardized as OpenSSF Model Signing (OMS), implementation-agnostic. — [OpenSSF](https://openssf.org/?p=8520); [model-transparency README](https://raw.githubusercontent.com/sigstore/model-transparency/main/README.md)
- Private Sigstore instances bootstrap trust with TUF, which handles metadata updates and key rotation. — [rh-model-signing (PyPI)](https://pypi.org/project/rh-model-signing/); [Red Hat: Model authenticity with Sigstore](https://next.redhat.com/2025/04/10/model-authenticity-and-transparency-with-sigstore/)
- Edge vendor pattern: sign AI model files and verify them on-device before every use against a configured public key. — [Thistle: securing AI models on edge devices](https://thistle.tech/blog/securing-ai-models-on-edge-devices)
- OWASP IoT I4 "Lack of Secure Update Mechanism" includes lack of firmware validation, secure delivery, anti-rollback, and notification of changes. — [OWASP IoT Project](https://owasp.org/www-project-internet-of-things/); [SecTigo summary](https://sectigostore.com/blog/owasp-iot-top-10-iot-vulnerabilities/)
- ETSI EN 303 645 5.3: products verify authenticity and integrity of updates (5.3-9, secondary numbering). — [METI mapping](https://www.meti.go.jp/policy/netsecurity/IoT_Reference.pdf)

### Inferences
- For GC-HUB "release pushed down" messages: the MQTT message should carry only a reference (version, digest); the edge fetches the artifact over HTTPS and verifies TUF/Uptane-style signed metadata (expiry, version number for freshness/anti-rollback, threshold signatures) before install; models additionally verified with OMS signature at every load.
- Keep signing keys offline/HSM; separate keys for software vs models vs zone config; device keys in TPM/secure element with secure/measured boot so a stolen edge disk cannot be cloned into a new identity.
- Zone configuration pushed down should also be signed and versioned (monotonic), so a broker compromise cannot downgrade detection zones.

### Gaps
- No source found that states how TUF/Uptane version metadata blocks rollback for models specifically; no integrated Uptane+Sigstore pipeline example.
- Secure boot/TPM guidance for edge AI hardware (e.g. NVIDIA Jetson) not researched.
- Device provisioning services (Azure DPS, EST) not researched.

## 3. IEC 62443, NIST SP 800-82r3 and mining-specific guidance

### Takeaway
NIST SP 800-82r3 (final, Sept 2023) is the current US OT guide with an SP 800-53r5 OT overlay; IEC 62443 zones-and-conduits is the standard model for segmenting cameras, edge and cloud links. No public ICMM or BHP OT-cyber guidance was found; Chile's Law 21.663 (ANCI) is the local regulatory anchor.

### Cited Findings
- NIST SP 800-82 Rev. 3 "Guide to Operational Technology (OT) Security", final 2023-09-28, supersedes Rev. 2; scope expanded beyond ICS; adds SP 800-53 Rev. 5 tailoring and an OT overlay with low/moderate/high baselines. — [NIST CSRC SP 800-82r3](https://csrc.nist.gov/pubs/sp/800/82/r3/final); [NIST news](https://csrc.nist.gov/News/2023/NIST-publishes-SP-800-82-Revision-3)
- A Rev. 4 draft (Sept 2026, comments to 30 Nov 2026) is reported only by a vendor blog; not confirmed on NIST. — [Secureframe blog](https://secureframe.com/blog/nist-800-82.md)
- IEC 62443: parts of an IACS with the same security level are grouped in zones; zones communicate through conduits (physical, electronic or process). — [Zscaler: What is IEC 62443](https://zscaler.com/zpedia/what-is-iec-62443); [Cisco IEC 62443 white paper](https://cisco.com/c/en/us/td/docs/solutions/Verticals/IoT_Security_Lab/IEC62443_WP.pdf)
- Mining integrators apply IEC 62443 zones together with NIST 800-82 practices. — [Rockwell Automation mining cybersecurity](https://www.rockwellautomation.com/en-us/capabilities/industrial-cybersecurity/industry-services/mining.html)
- Vendor reference architecture for mining ICS exists (Palo Alto Networks). — [Palo Alto mining blueprint](https://www.paloaltonetworks.com/resources/reference-architectures/mining-industrial-control-blueprint-reference)
- Chile: Framework Cybersecurity Law No. 21.663 created ANCI, in force January 2025; ANCI protocols and technical standards are binding for regulated entities. — [Chambers Cybersecurity 2026: Chile](https://chambers.com/practice-guides/guides/cybersecurity-2026/chile/law-and-practice)
- Chilean mining: OT maturity is lower than IT; practices cited include segmentation, inventory, patching and hardening of OT. — [Portal Minero](https://www.portalminero.com/vision-de-la-ciberseguridad-en-la-mineria-de-chile)

### Inferences
- Suggested zones for GC-HUB: (Z1) camera LAN per point; (Z2) edge compute per point; (Z3) site/cellular transport; (Z4) cloud ingestion (broker, HTTPS evidence API, MediaMTX); (Z5) web/BFF. Conduits: Z1→Z2 RTSP only (cameras never reach WAN); Z2→Z4 MQTT/TLS + HTTPS outbound only; Z4→Z1 RTSP pull only through an edge-initiated tunnel. Each conduit gets an explicit allow-list.
- Because GC-HUB only observes (no control of plant equipment) but does control PTZ motors and pushes zone configs, it is likely a low-to-moderate security level target; PTZ control and release push are the highest-integrity conduits.

### Gaps
- IEC 62443-3-3 SR/SL tables and 62443-4-2 component requirements (CR 1.x identity, CR 3.x integrity) not read from primary/ISA summary.
- No ICMM cyber guidance, no Australian ASD/AESCSF mining guidance, no public BHP OT cyber practice found in searches.
- Whether mining is an "essential service" or operator of vital importance under Chilean Law 21.663 not confirmed.

## 4. IP camera and VMS security

### Takeaway
Major camera brands (Hikvision, Dahua) have authentication-bypass and unauthenticated RCE flaws in CISA's KEV catalog, still exploited in 2026 campaigns; cameras must be isolated, patched and never reachable from WAN, and vendor choice should consider NDAA-style restrictions.

### Cited Findings
- CVE-2021-36260: unauthenticated command injection (RCE) in Hikvision web server; CISA advised applying latest firmware. — [CISA alert 2021-09-28](https://www.cisa.gov/news-events/alerts/2021/09/28/rce-vulnerability-hikvision-cameras-cve-2021-36260)
- CVE-2017-7921 (Hikvision improper authentication, CVSS 10) is in KEV catalogs (active exploitation). — [ADGM/UAE advisory](https://assets.adgm.com/download/assets/432318524+-+Exploited+Privilege+Escalation+Vulnerability+in+Hikvision+IP+Cameras.pdf/470d4ff21b7e11f19acbce30d7977638); [The Hacker News, March 2026](https://thehackernews.com/2026/03/hikvision-and-rockwell-automation-cvss.html)
- March 2026: CISA added Hikvision and Rockwell Automation flaws to KEV citing active exploitation. — [heise](https://heise.de/-11201526); [SecurityWeek](https://www.securityweek.com/cisa-warns-hikvision-camera-flaw-us-aims-rid-chinese-gear-networks/amp/)
- August 2024: CISA added Dahua CVE-2021-33044 and CVE-2021-33045 (authentication bypass) to KEV. — [SecurityWeek](https://www.securityweek.com/cisa-warns-of-exploited-vulnerabilities-impacting-dahua-products/amp/); [Security Affairs](https://securityaffairs.com/167414/uncategorized/u-s-cisa-dahua-ip-camera-linux-kernel-microsoft-exchange-server-bugs-its-known-exploited-vulnerabilities-catalog.html)
- March 2026 campaign (Iran-linked) against IP cameras of two manufacturers using five CVEs including CVE-2017-7921, CVE-2021-36260, CVE-2021-33044. — [HivePro TA2026076](https://hivepro.com/wp-content/uploads/2026/03/TA2026076.pdf)
- FBI flash (Dec 2024) on IP-camera botnet activity. — [IC3 CSA 241216](https://ic3.gov/CSA/2024/241216.pdf) (content not read; title only)
- RTSP credentials in MediaMTX/FFmpeg are passed in the URL (`rtsp://user:pass@host/...`); MediaMTX docs advise encryption or a VPN to protect plain credentials. — [MediaMTX authentication](https://mediamtx.org/docs/features/authentication)
- OWASP IoT I1 (default/hardcoded credentials) and ETSI 5.1 (no universal default passwords) apply to cameras. — [OWASP IoT](https://owasp.org/www-project-internet-of-things/); [iTeh EN 303 645](https://standards.iteh.ai/catalog/standards/sist/a9cbdb8b-3e14-4178-af7a-ded023baefe1/sist-en-303-645-v3-1-3-2024)

### Inferences
- Controls: unique per-camera credentials stored only on edge (secret store), disable UPnP/P2P cloud/telnet/unused ONVIF services, camera VLAN without internet route, edge is the only RTSP client, firmware inventory checked against KEV, RTSPS where supported, log camera config changes.
- RTSP URLs with credentials must be redacted from logs (MediaMTX, FFmpeg, app).

### Gaps
- No primary text found on NDAA Section 889 vendor lists or Chilean equivalents; ONVIF-specific CVEs and ONVIF security profile guidance not researched.

## 5. MediaMTX security

### Takeaway
MediaMTX ships with an anonymous `any` user with publish/read/playback; production must use JWT (JWKS) or HTTP auth with per-path permissions. 2026 saw many advisories, including a Critical CSRF→RCE on the Control API (Oct 2026) and a High playback-server auth bypass (Nov 2026); pin a current release and keep API/metrics/pprof off public listeners.

### Cited Findings
- Auth methods: internal (`authInternalUsers` with `user`, `pass` (argon2/sha256 hashes), `ips`, `permissions`), HTTP (`authMethod: http`, `authHTTPAddress`, response may set `expireAt`, `authHTTPExclude`), JWT (`authMethod: jwt`, `authJWTJWKS`, claim `mediamtx_permissions`, optional `authJWTIssuer`, `authJWTAudience`). Actions: `publish`, `read`, `playback`, `api`, `metrics`, `pprof`, scoped per `path` (regex with `~`). — [MediaMTX authentication docs](https://mediamtx.org/docs/features/authentication)
- Default sample config defines `user: any` with no password and `publish`, `read`, `playback` permissions. — [MediaMTX authentication docs](https://mediamtx.org/docs/features/authentication)
- Tokens: HLS/WebRTC via `Authorization: Bearer`; RTSP/RTMP via `token` query parameter; JWT length limits with FFmpeg (RTSP URL > 4096 chars, RTMP > 1024 fail). Brute-force: fail2ban example (maxretry 5, findtime 600, bantime 3600). — [MediaMTX authentication docs](https://mediamtx.org/docs/features/authentication)
- GitHub advisories (2026): GHSA-jh89-m3cv-fmv2 playback server allows unauthenticated access to all recordings when legacy `readUser/readPass` used (High, 2026-11-07); GHSA-w334-5mp5-h897 CSRF on Control API enables remote command execution via browser form POST (Critical, 2026-10-08); GHSA-7498-vjgw-9cr2 and GHSA-5jgv-c722-r5cg RTMP zero-length HEVC/H264 parameter sets cause crash (High, 2026-10-08); GHSA-438c-q3c2-xj75, GHSA-p8h6-6w9q-q7f3, GHSA-j55q-3r8w-j2r5 MoQ memory/DoS issues incl. pre-auth (High, Sept 2026); GHSA-9589-5p58-qph8 CORS wildcard echoes Origin with credentials (Moderate); GHSA-jj2r-4mgj-f964 non-constant-time credential comparison (Low); GHSA-ffc3-939v-3wpw HTTP logging middleware unauthenticated DoS (High). Fixed versions not shown on list page. — [MediaMTX security advisories](https://github.com/bluenviron/mediamtx/security/advisories)
- CVE-2026-27143 / GHSA-2ccx-cjjh-r2j8: vulnerable dependency (Go), rated Low by GitHub (CVSS 4.0 2.7) but "critical" by Vulert; fix referenced in v1.18.0. — [OSV GHSA-2ccx-cjjh-r2j8](https://osv.dev/vulnerability/GHSA-2ccx-cjjh-r2j8); contradicted in severity by [Vulert](https://vulert.com/vuln-db/mediamtx-affected-by-cve-2026-27143-due-to-vulnerable-dependency-in-github-com-bluenviron-mediamtx)
- Aikido reports credentials exposed through URL query parameters in 1.0.0–1.17.1, fixed in 1.18.0. — [Aikido AIKIDO-2026-10605](https://intel.aikido.dev/cve/AIKIDO-2026-10605)

### Inferences
- For GC-HUB: `authMethod: jwt` with JWKS from the BFF, short-lived (1–5 min) tokens scoped to `read` on one path (`P-03/ptz`), `aud` dedicated to MediaMTX; no `any` user; `api`, `metrics`, `pprof` bound to localhost/internal network only (the Control API CSRF advisory shows browser-reachable API is dangerous); disable unused protocols (RTMP, SRT, MoQ) to shrink the attack surface hit by 2026 advisories; disable `playback` unless needed and never use legacy `readUser/readPass`; do not enable CORS wildcard.
- WebRTC: restrict ICE to a fixed UDP port range and configured TURN with time-limited credentials; prefer TURN over TLS through the corporate edge.
- Track `github.com/bluenviron/mediamtx` advisories in Renovate/OSV; pin image by digest.

### Gaps
- Exact fixed versions for each 2026 GHSA not retrieved (per-advisory pages returned 404 via fetch); the Aikido "code injection" item (AIKIDO-2026-10915) has no CVE and was not verified.
- MediaMTX TURN/ICE configuration and its security guidance not fetched.

## 6. Cellular/satellite link security and evidence integrity

### Takeaway
No authoritative source was retrieved for private APN/WireGuard design; for evidence, C2PA-style signed manifests with SHA-256 hashes and trusted timestamps give tamper-evidence and a chain of custody, but do not prove a scene is real and are stripped by re-encoding.

### Cited Findings
- C2PA: assertions (device, thumbnail, hashes binding the asset) are wrapped in a digitally signed claim; uses SHA-256, X.509 certificates and signatures; any change to asset or metadata invalidates hash/signature. — [C2PA spec 2.2](https://c2pa.org/specifications/specifications/2.2/specs/C2PA_Specification.html); [C2PA FAQ](https://www.c2pa.org/faq)
- With trusted time-stamps, C2PA claim signatures can be validated indefinitely to show they were signed while credentials were valid and not revoked. — [C2PA spec 2.2](https://c2pa.org/specifications/specifications/2.2/specs/C2PA_Specification.html)
- Limits: C2PA "was not designed to determine authenticity"; credentials are stripped by screenshots, re-encoding and most upload paths; a manifest is evidence when present and silent when absent. — [arXiv 2604.24890](https://arxiv.org/pdf/2604.24890)
- Authenticated capture prototype: firmware hashes pixels + EXIF and signs with a unique factory key; time agreement between camera and validator is a known issue. — [Stanford Starling](https://starling.stanford.edu/prototypes/authenticated-camera-capture/)
- C2PA can be produced on Arm embedded devices. — [Arm learning path](https://learn.arm.com/learning-paths/embedded-and-microcontrollers/c2pa-on-arm/1-understand-the-c2pa/)

### Inferences
- Edge should hash (SHA-256) each anonymized image/clip at creation, sign hash + metadata (point, camera, time, model version, anonymization version) with the device key, store in an append-only local buffer while offline, and upload with the signature; the cloud verifies, stores the hash in the audit log and refuses duplicates or out-of-sequence items. Anonymization must happen before signing, so the signed artifact is the anonymized one.
- Link: outbound-only connections from edge (no inbound ports on cellular IP), private APN or IPsec/WireGuard tunnel to a cloud gateway, plus mTLS end to end so the transport is not the trust anchor (zero-trust).
- Offline buffer: encrypt at rest, bound size, monotonic sequence numbers so gaps are detectable after reconnect.

### Gaps
- No source fetched on private APN, WireGuard vs IPsec for IoT, satellite (e.g. Starlink) security, or GSMA IoT security guidelines.
- No source on legal admissibility of signed evidence in Chile.

## 7. Adversarial attacks on vision AI (PPE detection), model integrity

### Takeaway
Physical adversarial patches against YOLO-family detectors (including YOLOv5–v10) are demonstrated for person detection; no published attack specific to PPE/helmet detectors was found. Real-world efficacy is fragile, and defences such as a "patch" class exist.

### Cited Findings
- Naturalistic adversarial patches adapted to Ultralytics YOLOv5, v8, v9 and v10 achieve high evasion on INRIA and MPII person datasets. — [Springer, Int. J. Inf. Security, s10207-025-01067-3](https://link.springer.com/article/10.1007/s10207-025-01067-3)
- Physical-world tests show maintaining patch efficacy is challenging and depends on size, position, rotation, brightness and hue. — [arXiv 2410.19863](https://arxiv.org/abs/2410.19863)
- A patch can suppress detections across the whole image, not only the covered object (YOLOv3). — [Lee & Kolter, arXiv 1906.11897](https://arxiv.org/pdf/1906.11897)
- Ad-YOLO adds a "patch" class to YOLO to detect adversarial patches with negligible inference cost, evaluated on human detection. — [arXiv 2103.08860](https://arxiv.org/pdf/2103.08860)
- Survey covers adversarial clothing and camouflage textures against person detectors. — [arXiv 2209.15179](https://arxiv.org/pdf/2209.15179)
- Model integrity: sign models (OMS/Sigstore) and verify before every load on edge. — [Sigstore model-transparency v1.0](https://blog.sigstore.dev/model-transparency-v1.0); [Thistle](https://thistle.tech/blog/securing-ai-models-on-edge-devices)

### Inferences
- Realistic threat at a mine is a worker evading a "missing PPE" or "zone intrusion" alert (patch, clothing, covering the lens), not a sophisticated attacker; controls: multi-camera corroboration (panoramic + PTZ), camera tamper/occlusion detection reported as health events, human review of each finding (already in GC-HUB design), monitoring of detection rates per point for sudden drops.
- Data poisoning: control training data provenance and label review; model theft: models on edge disk are extractable without disk encryption/TPM binding.

### Gaps
- No PPE/helmet-specific adversarial study found; NIST AI 100-2 (adversarial ML taxonomy) and OWASP ML Top 10 not fetched.
