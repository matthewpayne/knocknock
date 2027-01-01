// SPDX-License-Identifier: MIT
// Knock companion: persistent configuration, physically enabled setup and HTTPS renewal.
#include <Arduino.h>
#include <esp_mac.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <Preferences.h>
#include <Update.h>
#include <time.h>
#include "trust.h"
#include <memory>
#include <atomic>
#include "resolver.h"
#include "vault.h"
#include <mbedtls/base64.h>
#include <mbedtls/pkcs5.h>
#include <mbedtls/gcm.h>

constexpr char VERSION[] = "0.8.0";
bool keyPending = false;
String keyBoardId() {
  uint8_t mac[6];
  if (esp_efuse_mac_get_default(mac) != ESP_OK) return "";
  char id[13];
  snprintf(id, sizeof(id), "%02x%02x%02x%02x%02x%02x", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  return String(id);
}
constexpr int BUTTON = 9, LED = 8; // SuperMini: BOOT and active-low blue LED.
constexpr uint32_t SETUP_MS = 600000, RENEW_MS = 300000, RETRY_MS = 900000;
Preferences prefs;
WebServer web(80);
DNSServer dns;
String csrf;
bool portal = false, rebootPending = false, uploadAllowed = false, uploadOk = false;
uint32_t portalStart = 0, rebootAt = 0, nextRenew = 0, lastConnect = 0, heldAt = 0;
int lastHttp = 0;
bool renewed = false, testFallback = false;
String connectionDetail, bootId;
uint32_t identifyUntil = 0, sleepAt = 0, wakeAt = 0;
// A short timer restart clears cached answers and restores DHCP DNS. Only
// the candidate resolver crosses this boundary, never a credential.
RTC_DATA_ATTR char dnsCandidate[72] = {};
RTC_DATA_ATTR char dnsResult[10] = "ready";
Resolver trial;
bool testingDns = false;

bool parseDns(const String &cmd, Resolver &out) {
  if (!cmd.startsWith("dns:") || cmd.length() >= sizeof(dnsCandidate)) return false;
  int at = 4;
  for (String *part : {&out.mode, &out.primary, &out.secondary}) {
    int end = cmd.indexOf(':', at);
    if (end < at) return false;
    *part = cmd.substring(at, end);
    at = end + 1;
  }
  out.fallback = cmd.substring(at);
  return out.valid();
}
RTC_DATA_ATTR char cycleId[17] = {};
RTC_DATA_ATTR uint64_t uptimeBase = 0;

bool validInterval(const String &value) {
  return value == "0" || value == "1" || value == "4" || value == "6" || value == "12" || value == "24";
}
bool storageReady = false, badRecord = false, online = false, powerSet = false;
std::atomic<unsigned> disconnectReason{0};
uint32_t lastReport = 0;

String randomSecret() {
  char value[33];
  snprintf(value, sizeof(value), "%08lx%08lx%08lx%08lx", (unsigned long)esp_random(),
    (unsigned long)esp_random(), (unsigned long)esp_random(), (unsigned long)esp_random());
  return String(value);
}
String escapeHtml(String text) {
  text.replace("&", "&amp;"); text.replace("<", "&lt;"); text.replace(">", "&gt;");
  text.replace("\"", "&quot;"); text.replace("'", "&#39;"); return text;
}
void restartSoon() { rebootPending = true; rebootAt = millis() + 1500; }
bool validEndpoint(const String &url) {
  if (!url.startsWith("https://") || !url.endsWith("/api/v1/knock") || url.length() > 256) return false;
  String authority = url.substring(8, url.indexOf('/', 8));
  if (authority.isEmpty() || url.substring(8 + authority.length()) != "/api/v1/knock") return false;
  for (char c : url) if (c <= ' ' || c == 127 || c == '@' || c == '#' || c == '?' || c == '\\') return false;
  return true;
}
// Version 1: USB and QR share the same authenticated, length-prefixed UTF-8 record.
struct Settings {
  int hours = 0;
  String url, key, user, password, root, names[4], passwords[4];
  Resolver dns;
  int count = 0;
};
Settings settings;
String pairing, incoming, serialLine, qrParts;
int nextPart = 1, partCount = 0, network = 0;
bool firstSetup = false;
bool readField(const String &record, int &at, String &value) {
  int colon = record.indexOf(':', at);
  if (colon <= at || colon - at > 4) return false;
  for (int i = at; i < colon; ++i) if (!isDigit(record[i])) return false;
  int length = record.substring(at, colon).toInt();
  if (colon + 1 + length > (int)record.length()) return false;
  value = record.substring(colon + 1, colon + 1 + length);
  at = colon + 1 + length;
  return value.length() == length;
}
bool validSettings(const Settings &s) {
  if (!s.dns.valid() || !validEndpoint(s.url) || s.key.length() != 64 || s.user.isEmpty() || s.user.length() > 32 ||
      s.password.length() < 12 || s.password.length() > 63 || s.root.length() > 4096 ||
      s.count < 1 || s.count > 4) return false;
  for (char c : s.key) if (!isxdigit((unsigned char)c)) return false;
  for (char c : s.user) if (!isalnum((unsigned char)c) && c != '-' && c != '_') return false;
  for (char c : s.password) if (c < 32 || c > 126) return false;
  if (!s.root.isEmpty() && (!s.root.startsWith("-----BEGIN CERTIFICATE-----") ||
      s.root.indexOf("-----END CERTIFICATE-----") < 0 || s.root.indexOf("PRIVATE KEY") >= 0)) return false;
  for (int i = 0; i < s.count; ++i) {
    int n = s.passwords[i].length();
    if (!s.names[i].length() || s.names[i].length() > 32 || n > 63 || (n && n < 8)) return false;
    for (int j = 0; j < i; ++j) if (s.names[j] == s.names[i]) return false;
  }
  return true;
}
bool decodeSettings(const String &record, Settings &s) {
  int at = 0;
  if (record.startsWith("6:sleep1")) {
    at = 8;
    String hours;
    if (!readField(record, at, hours) || !validInterval(hours)) return false;
    s.hours = hours.toInt();
  }
  if (record.startsWith("4:dns1", at)) {
    at += 6;
    for (String *field : {&s.dns.mode, &s.dns.primary, &s.dns.secondary, &s.dns.fallback})
      if (!readField(record, at, *field)) return false;
  }
  for (String *field : {&s.url, &s.key, &s.user, &s.password, &s.root})
    if (!readField(record, at, *field)) return false;
  while (at < (int)record.length() && s.count < 4) {
    if (!readField(record, at, s.names[s.count]) || !readField(record, at, s.passwords[s.count])) return false;
    ++s.count;
  }
  return at == record.length() && validSettings(s);
}
String encodeSettings(const Settings &s) {
  String record;
  auto append = [&](const String &v) { record += String(v.length()) + ":" + v; };
  if (s.hours) { append("sleep1"); append(String(s.hours)); }
  append("dns1"); append(s.dns.mode); append(s.dns.primary); append(s.dns.secondary); append(s.dns.fallback);
  for (const String *field : {&s.url, &s.key, &s.user, &s.password, &s.root}) append(*field);
  for (int i = 0; i < s.count; ++i) { append(s.names[i]); append(s.passwords[i]); }
  return record;
}
bool saveSettings(const Settings &s, bool restart = true) {
  if (!validSettings(s) || rebootPending) return false;
  String record = encodeSettings(s);
  Settings check;
  if (!decodeSettings(record, check) || check.count != s.count) return false;
  if (!vault::write(prefs, record)) return false;
  pairing = "";
  if (restart) restartSoon();
  return true;
}
void loadConfig() {
  const bool sealed = prefs.isKey(vault::sealed);
  // A protected key's purpose alone cannot identify its owner. Require a
  // physical USB opt-in after erasure before any use of an unfamiliar KEY4.
  const bool trusted = prefs.getBool("trust-key4", false);
  if (vault::slot < 0 && (sealed || trusted)) vault::slot = 4;
  if (vault::slot >= 0 && !vault::compatible(vault::slot)) {
    badRecord = true;
    storageReady = false;
    return;
  }
  if (vault::slot < 0 && !esp_efuse_key_block_unused(EFUSE_BLK_KEY4)) {
    keyPending = vault::compatible(4) && keyBoardId().length() == 12;
    badRecord = !keyPending;
    storageReady = false;
    return;
  }
  if (!sealed && !prefs.isKey(vault::plain)) return;
  String record;
  if (!vault::read(prefs, record) || !decodeSettings(record, settings)) {
    badRecord = true;
  } else if (vault::slot >= 0 && prefs.isKey(vault::plain)) {
    // Only a verified slot with an explicit policy can migrate. Keep the original until verified.
    badRecord = sealed ? !prefs.remove(vault::plain) : !vault::write(prefs, record);
  }
  if (badRecord) {
    storageReady = false;
    settings = Settings();
  }
}

#include "remote.h"

// Append only. Never disconnect or replace a working profile to test a backup.
const char *wifiResult = "ready";
const char *appendNetwork(const String &payload) {
  if (settings.count >= 4) return "full";
  if (payload.length() > 196) return "invalid";
  String record = remote::openRecord(payload, "Knocknock/wifi/v1");
  const size_t length = record.length();
  Settings next = settings;
  int at = 0, index = next.count;
  if (!readField(record, at, next.names[index]) || !readField(record, at, next.passwords[index]) ||
      at != (int)length || next.passwords[index].length() < 8) return "invalid";
  for (int i = 0; i < index; ++i) if (next.names[i] == next.names[index]) return "duplicate";
  ++next.count;
  if (!validSettings(next)) return "invalid";
  if (!saveSettings(next, false)) return "failed";
  settings = next;
  return "added";
}

// The random AES key is available only over physical USB during this setup window.
bool importEnvelope(String payload) {
  if (!portal || rebootPending || pairing.length() != 32 || payload.length() < 160 || payload.length() > 8000) return false;
  payload.replace('-', '+'); payload.replace('_', '/');
  while (payload.length() % 4) payload += '=';
  size_t size = 0;
  std::unique_ptr<uint8_t[]> bytes(new uint8_t[payload.length()]);
  if (mbedtls_base64_decode(bytes.get(), payload.length(), &size,
      (const unsigned char*)payload.c_str(), payload.length()) || size < 29) return false;
  uint8_t key[16];
  for (int i = 0; i < 16; ++i) key[i] = strtoul(pairing.substring(i*2, i*2+2).c_str(), nullptr, 16);
  size_t len = size - 28;
  std::unique_ptr<uint8_t[]> plain(new uint8_t[len + 1]());
  mbedtls_gcm_context ctx;
  mbedtls_gcm_init(&ctx);
  int error = mbedtls_gcm_setkey(&ctx, MBEDTLS_CIPHER_ID_AES, key, 128);
  if (!error) error = mbedtls_gcm_auth_decrypt(&ctx, len, bytes.get(), 12, nullptr, 0,
      bytes.get()+12+len, 16, bytes.get()+12, plain.get());
  mbedtls_gcm_free(&ctx);
  if (error || memchr(plain.get(), 0, len)) return false;
  Settings next;
  return decodeSettings(String((char*)plain.get()), next) && saveSettings(next);
}

void serialSetup() {
  for (int budget = 256; budget && Serial.available() && !rebootPending; --budget) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c != '\n') {
      if (serialLine.length() < 160) serialLine += c;
      continue;
    }
    String cmd = serialLine;
    serialLine = "";
    if (cmd == "KNOCK/1 HELLO") Serial.println("KNOCK/1 READY " + pairing);
    else if (cmd == "KNOCK/1 SLEEP") Serial.println("KNOCK/1 SLEEP1");
    else if (cmd == "KNOCK/1 DNS") Serial.println("KNOCK/1 DNS1");
    else if (cmd == "KNOCK/1 BEGIN") { incoming = ""; Serial.println("KNOCK/1 ACK"); }
    else if (cmd.startsWith("KNOCK/1 DATA ") && incoming.length() + cmd.length() - 13 <= 8000) {
      incoming += cmd.substring(13);
      Serial.println("KNOCK/1 ACK");
    } else if (cmd == "KNOCK/1 SAVE") {
      Serial.println(importEnvelope(incoming) ? "KNOCK/1 SAVED" : "KNOCK/1 ERROR");
      incoming = "";
    } else Serial.println("KNOCK/1 ERROR");
  }
}
bool authenticated() {
  if (firstSetup || web.client().localIP() != WiFi.softAPIP()) {
    web.send(403, "text/plain", "Use the configured device setup network."); return false;
  }
  if (web.authenticate(settings.user.c_str(), settings.password.c_str())) return true;
  web.requestAuthentication(); return false;
}
bool authorizedPost() {
  return authenticated() && web.arg("csrf") == csrf;
}
void pairingPage() {
  web.sendHeader("Cache-Control", "no-store");
  web.send(200, "text/html", F(R"HTML(<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Knocknock setup</title><style>body{font:16px system-ui;max-width:480px;margin:30px auto;padding:20px}textarea,button{width:100%;padding:12px;box-sizing:border-box}button{background:#12765b;color:white;border:0;border-radius:9px}</style>
<h1>Pair your device</h1><p id="status">Connect USB to Knocknock Admin or scan the encrypted QR with your phone camera. Stay on this Wi-Fi.</p>
<details><summary>Paste encrypted transfer</summary><textarea id="packet" rows="5"></textarea><button id="send">Apply settings</button></details>
<script>
const statusText=document.getElementById('status');
async function apply(part){
  if(!/^v1\.[1-8]\.[1-8]\.[a-zA-Z0-9_-]{1,8000}$/.test(part))return statusText.textContent='Check the transfer.';
  try{
    const r=await fetch('/pair',{method:'POST',body:new URLSearchParams({part})});
    statusText.textContent=await r.text();
  }catch{statusText.textContent='Connection lost. Check the device before retrying.'}
}
function scan(){
  const part=location.hash.slice(1);
  if(!part)return;
  history.replaceState(null,'',location.pathname);
  apply(part);
}
document.getElementById('send').onclick=()=>apply('v1.1.1.'+document.getElementById('packet').value.trim());
window.onhashchange=scan;scan();
</script>)HTML"));
}

void acceptPart() {
  String value = web.arg("part");
  if (web.client().localIP() != WiFi.softAPIP() || rebootPending || !value.startsWith("v1.") || value.length() < 8 || value.length() > 8007 ||
      value[4] != '.' || value[6] != '.' || value[3] < '1' || value[3] > '8' ||
      value[5] < value[3] || value[5] > '8') {
    web.send(400, "text/plain", "Invalid transfer."); return;
  }
  int part = value[3] - '0', count = value[5] - '0';
  if (part == 1) { nextPart = 1; qrParts = ""; partCount = count; }
  if (nextPart != part || count != partCount || qrParts.length() + value.length() - 7 > 8000) {
    web.send(400, "text/plain", "Scan the codes in order, starting with 1."); return;
  }
  qrParts += value.substring(7);
  ++nextPart;
  if (part < count) {
    web.send(200, "text/plain", "Received. Scan code " + String(nextPart) + " of " + String(count) + "."); return;
  }
  bool ok = importEnvelope(qrParts);
  qrParts = ""; nextPart = 1;
  web.send(ok ? 200 : 400, "text/plain", ok ? "Saved. Restarting. Rejoin your normal Wi-Fi." :
    "Transfer rejected. Check the pairing code and settings, then start from code 1.");
}
void page() {
  if (firstSetup) return pairingPage();
  if (!authenticated()) return;
  web.sendHeader("Cache-Control", "no-store");
  String html = F("<!doctype html><meta name='viewport' content='width=device-width'><title>Knock companion</title><style>body{font:16px system-ui;max-width:650px;margin:30px auto;padding:16px}input,textarea,button{box-sizing:border-box;width:100%;padding:10px;margin:6px 0 16px}textarea{height:180px}</style><h1>Knock companion</h1>");
  html += vault::slot >= 0 ? "<p>Settings encrypted with the board hardware key.</p>" :
    "<p>Settings stored without encryption. Hardware key not enabled.</p>";
  html += "<p>Firmware " + String(VERSION) + ". Wi-Fi: " + String(WiFi.status() == WL_CONNECTED ? "connected" : "disconnected") + ". Last renewal HTTP status: " + String(lastHttp) + ".</p>";
  html += "<p>Setup closes after 10 minutes. Saved passwords and keys are never displayed.</p><form method='post' action='/save'><input type='hidden' name='csrf' value='" + csrf + "'>";
  html += "<label>Primary Wi-Fi name (2.4 GHz)<input name='ssid' maxlength='32' required value='" + escapeHtml(settings.names[0]) + "'></label>";
  html += F("<label>Wi-Fi password (blank keeps saved password)<input type='password' name='wifi' maxlength='63' autocomplete='new-password'></label><label><input style='width:auto' type='checkbox' name='open' value='1'> Open Wi-Fi network (clear password)</label>");
  html += "<label>Knock API URL<input name='url' required value='" + escapeHtml(settings.url) + "' placeholder='https://knock.example.com/api/v1/knock'></label>";
  auto option = [](String value, String label, const String &chosen) {
    return "<option value='" + value + "'" + (value == chosen ? " selected>" : ">") + label + "</option>";
  };
  auto providers = [&](const String &v) {
    return option("cloudflare", "Cloudflare HTTPS (1.1.1.1 / 1.0.0.1)", v) +
      option("google", "Google HTTPS (8.8.8.8 / 8.8.4.4)", v);
  };
  const auto &d = settings.dns;
  html += "<h2>DNS resolution</h2><label>API hostname resolver <select name='dnsMode'>" +
    option("auto", "Automatic (DHCP)", d.mode) + providers(d.mode) +
    option("custom", "Custom IPv4 (unencrypted)", d.mode) + "</select></label>";
  html += "<label>Custom primary DNS<input name='dns1' value='" + escapeHtml(d.primary) + "'></label>";
  html += "<label>Custom secondary DNS<input name='dns2' value='" + escapeHtml(d.secondary) + "'></label>";
  html += "<label>Secure fallback for Automatic or Custom <select name='dnsFallback'>" +
    option("off", "Off", d.fallback) + providers(d.fallback) + "</select></label>";
  html += F("<p>Fallback shares the API hostname with this provider only after a connection failure.</p>");
  html += F("<label>Device API key (blank keeps saved key)<input type='password' name='key' maxlength='64' autocomplete='new-password'></label><label>Root CA certificate (PEM; blank uses saved certificate or ISRG Root X1)<textarea name='ca' maxlength='4096'></textarea></label><button>Save and restart</button></form>");
  // SECURITY: the upload endpoint exists only during a physical setup window.
  html += "<h2>Firmware update</h2><p>Upload firmware.bin built for this board. Settings are retained. Only install firmware you trust.</p><form method='post' enctype='multipart/form-data' action='/update?csrf=" + csrf + "'><input type='file' name='firmware' accept='.bin' required><button>Install firmware</button></form>";
  web.send(200, "text/html", html);
}
void registerRoutes();
void startPortal() {
  if (portal) return;
  pairing = randomSecret(); nextPart = 1; qrParts = ""; incoming = ""; serialLine = "";
  testingDns = false; dnsCandidate[0] = 0;
  sleepAt = 0; portal = true; portalStart = millis(); csrf = randomSecret();
  WiFi.mode(WIFI_AP_STA);
  String name = "Knock-" + WiFi.macAddress().substring(12); name.replace(":", "");
  WiFi.softAP(name.c_str(), firstSetup ? nullptr : settings.password.c_str());
  WiFi.setTxPower(WIFI_POWER_8_5dBm); // IMPORTANT: required immediately after softAP on this SuperMini.
  dns.start(53, "*", WiFi.softAPIP());
  Serial.printf("Setup Wi-Fi: %s\nPage: http://knock.lan/ or http://192.168.4.1/\n", name.c_str());
  Serial.println("For a manual QR pairing code, send KNOCK/1 HELLO over serial.");
  static bool registered = false;
  if (!registered) { registerRoutes(); registered = true; }
  web.begin();
}

void registerRoutes() {
  web.on("/pair", HTTP_POST, acceptPart);
  web.on("/pair", HTTP_GET, pairingPage);
  web.on("/", HTTP_GET, page);
  web.on("/save", HTTP_POST, []() {
    if (!authorizedPost()) { web.send(403, "text/plain", "Setup session required"); return; }
    Settings next = settings;
    next.names[0] = web.arg("ssid");
    next.url = web.arg("url"); next.url.trim();
    next.dns.mode = web.arg("dnsMode");
    next.dns.primary = next.dns.mode == "custom" ? web.arg("dns1") : String();
    next.dns.secondary = next.dns.mode == "custom" ? web.arg("dns2") : String();
    next.dns.fallback = Resolver::secure(next.dns.mode) ? "off" : web.arg("dnsFallback");
    if (web.hasArg("open")) next.passwords[0] = "";
    else if (!web.arg("wifi").isEmpty()) next.passwords[0] = web.arg("wifi");
    if (!web.arg("key").isEmpty()) next.key = web.arg("key");
    if (!web.arg("ca").isEmpty()) next.root = web.arg("ca");
    if (!saveSettings(next)) {
      web.send(400, "text/plain", "Check settings and available storage. Previous settings retained."); return;
    }
    web.send(200, "text/plain", "Saved. Restarting. Reconnect to your normal Wi-Fi.");
  });
  web.on("/update", HTTP_POST, []() {
    if (!authorizedPost()) { web.send(403, "text/plain", "Setup session required"); return; }
    web.send(uploadOk ? 200 : 400, "text/plain", uploadOk ? "Updated. Restarting." : "Update failed. Use the correct firmware.bin or recover over USB.");
    if (uploadOk) restartSoon();
  }, []() {
    HTTPUpload &file = web.upload();
    if (file.status == UPLOAD_FILE_START) {
      uploadOk = false;
      uploadAllowed = authorizedPost() && ESP.getFlashChipSize() >= 4 * 1024 * 1024;
      if (uploadAllowed) uploadAllowed = Update.begin(UPDATE_SIZE_UNKNOWN);
    } else if (file.status == UPLOAD_FILE_WRITE && uploadAllowed) {
      if (Update.write(file.buf, file.currentSize) != file.currentSize) { Update.abort(); uploadAllowed = false; }
    } else if (file.status == UPLOAD_FILE_END && uploadAllowed) {
      uploadOk = Update.end(true); uploadAllowed = false;
    } else if (file.status == UPLOAD_FILE_ABORTED) { Update.abort(); uploadAllowed = false; }
  });
  web.onNotFound([]() { web.sendHeader("Location", "http://192.168.4.1/"); web.send(302); });
}

// The USB monitor may open well after boot. Repeat status without revealing credentials.
void reportStatus() {
  lastReport = millis();
  Serial.printf("[Knocknock %s] uptime=%lus profiles=%d ", VERSION, (unsigned long)(lastReport / 1000), settings.count);
  if (keyPending) { Serial.println("KEY4 confirmation required " + keyBoardId()); return; }
  if (badRecord) { Serial.println("Settings locked or invalid. Check the storage key and firmware."); return; }
  if (!storageReady) { Serial.println("Storage unavailable"); return; }
  Serial.print(vault::slot >= 0 ? "storage=hardware-key " : "storage=plaintext ");
  if (portal) {
    Serial.printf("Setup active, %lus remaining. Renewals paused.\n",
      (unsigned long)((SETUP_MS - min(SETUP_MS, lastReport - portalStart)) / 1000));
    return;
  }
  if (firstSetup) { Serial.println("No configuration. Hold BOOT for 3 seconds."); return; }
  Serial.printf("interval=%dh ", settings.hours);
  Serial.printf("DNS=%s fallback=%s ", settings.dns.mode.c_str(), testFallback ? "cloudflare(test)" : settings.dns.fallback.c_str());
  Serial.printf("profile=%d TX=%s ", network + 1, powerSet ? "8.5dBm" : "unset");
  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("Wi-Fi connected IP=%s signal=%ddBm time=%s lastHTTP=%d\n",
      WiFi.localIP().toString().c_str(), (int)WiFi.RSSI(),
      time(nullptr) >= 1700000000 ? "ready" : "waiting", lastHttp);
    if (!connectionDetail.isEmpty()) Serial.println(connectionDetail);
  } else {
    const unsigned reason = disconnectReason.load();
    Serial.printf("Wi-Fi offline status=%d lastDisconnect=%u (%s)\n", (int)WiFi.status(), reason,
      reason ? WiFi.STA.disconnectReasonName((wifi_err_reason_t)reason) : "none");
  }
}

void connectNetwork() {
  lastConnect = millis();
  online = false;
  disconnectReason = 0;
  // Wait for the station driver before applying the SuperMini radio setting.
  powerSet = WiFi.STA.begin() && WiFi.setTxPower(WIFI_POWER_8_5dBm);
  Serial.printf("Joining Wi-Fi profile %d/%d\n", network + 1, settings.count);
  WiFi.begin(settings.names[network].c_str(), settings.passwords[network].c_str());
  if (!powerSet) powerSet = WiFi.setTxPower(WIFI_POWER_8_5dBm);
  reportStatus();
}
// Reuse HTTPClient's parsed destination. A failed transport never gets a plaintext retry.
class RenewalClient : public HTTPClient {
public:
  String diagnose(ApiTransport &tls) {
    if (tls.failure.length()) return tls.failure;
    char message[160] = {};
    const int error = tls.lastError(message, sizeof(message));
    if (error < -1) {
      return String("TLS error ") + error + " " + message +
        (settings.root.isEmpty() ? " (ISRG Root X1)" : " (custom CA)");
    }
    IPAddress address = tls.lastAddress;
    // Connect only to the configured host and port. No application data is sent.
    WiFiClient probe;
    const bool reachable = probe.connect(address, _port, 3000);
    probe.stop();
    return String("DNS resolved, TCP port ") + _port +
      (reachable ? " reachable. HTTPS connection failed." : " unreachable.");
  }
};

void finishDnsTrial(bool success) {
  // Restore DHCP and clear any custom resolver cache even after a failure.
  testingDns = false;
  strcpy(dnsResult, success ? "saved" : "rollback");
  sleepAt = millis() + 100;
  wakeAt = sleepAt + 1000;
  nextRenew = millis() + 30000;
}

void renew() {
  // SECURITY: never bypass certificate validation or follow redirects with the bearer key.
  if (time(nullptr) < 1700000000) { Serial.println("Waiting for network time before HTTPS"); nextRenew = millis() + 30000; return; }
  Resolver active = settings.dns;
  if (remote::testing && remote::dnsChanged) active.fallback = "off";
  if (testingDns) {
    String host = settings.url.substring(8, settings.url.indexOf('/', 8));
    IPAddress literal;
    if (host.startsWith("[") || literal.fromString(host.substring(0, host.indexOf(':')))) {
      finishDnsTrial(false);
      return;
    }
    active = trial;
    active.fallback = "off";
  } else if (testFallback) active.fallback = "cloudflare";
  ApiTransport tls(active, settings.root.isEmpty() ? DEFAULT_CA : settings.root.c_str());
  tls.setHandshakeTimeout(15);
  RenewalClient http;
  connectionDetail = "";
  http.setConnectTimeout(10000); http.setTimeout(10000);
  http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
  if (!http.begin(tls, settings.url)) {
    Serial.println("HTTPS initialization failed");
    renewed = false; nextRenew = millis() + RETRY_MS;
    if (remote::testing) remote::finish(false);
    if (testingDns) finishDnsTrial(false);
    return;
  }
  // Report only bounded device data. Keep local addresses, SSIDs and credentials private.
  const char *responseFields[] = {"X-Knock-Command", "X-Knock-Wake-Seconds", "X-Knock-Wifi", "X-Knock-Settings"};
  http.collectHeaders(responseFields, 4);
  String info = String("c3-v1;") + VERSION + ";" + String(uptimeBase + esp_timer_get_time() / 1000000LL) +
    ";" + String(WiFi.RSSI()) + ";" + String(network + 1) + ";" + settings.dns.mode + ";" +
    settings.dns.fallback + ";" + (vault::slot >= 0 ? "hardware" : "plain") + ";" + bootId + ";" + String(settings.hours);
  info += ";";
  info += testingDns ? "trial" : dnsResult;
  // Keep c3-v1 readable by servers that predate Wi-Fi commands.
  http.addHeader("X-Knock-Wifi-Status", String(settings.count) + ";" + wifiResult);
  if (remote::testing) http.addHeader("X-Knock-Settings", "trial");
  else http.addHeader("X-Knock-Settings", remote::outcome + ";" + remote::snapshot());
  http.addHeader("X-Knock-Device", info);
  http.addHeader("Authorization", "Bearer " + settings.key);
  lastHttp = http.POST("");
  renewed = lastHttp == 200;
  if (remote::testing) {
    bool verified = renewed && http.header("X-Knock-Settings") == "verified";
    http.end();
    remote::finish(verified);
    return;
  }
  if (testingDns) {
    http.end();
    Settings next = settings;
    next.dns = trial;
    finishDnsTrial(renewed && saveSettings(next, false));
    return;
  }
  if (renewed) {
    strcpy(dnsResult, "ready");
    const String command = http.header("X-Knock-Command");
    if (remote::outcome != "ready") {
      remote::outcome = "ready";
      if (prefs.isKey(remote::result)) prefs.remove(remote::result);
    }
    if (command == "settings") {
      String payload = http.header("X-Knock-Settings");
      http.end();
      if (payload.length() >= 80 && payload.length() <= 7600 &&
          prefs.putBytes(remote::stage, payload.c_str(), payload.length()) == payload.length()) ESP.restart();
      remote::outcome = "invalid";
      nextRenew = millis() + 3000;
      return;
    }
    wifiResult = "ready";
    if (command == "wifi-add") {
      String payload = http.header("X-Knock-Wifi");
      http.end();
      wifiResult = appendNetwork(payload);
      remote::preview = "";
      Serial.printf("Add Wi-Fi profile: %s\n", wifiResult);
      nextRenew = millis() + 3000; // Report the result before sleeping.
      return;
    }
    Resolver candidate;
    if (parseDns(command, candidate)) {
      command.toCharArray(dnsCandidate, sizeof(dnsCandidate));
      sleepAt = millis() + 100;
      wakeAt = sleepAt + 1000;
      http.end();
      nextRenew = millis() + RENEW_MS;
      return;
    }
    if (command == "identify") identifyUntil = millis() + 30000;
    if (command == "restart") restartSoon();
    if (command.startsWith("interval-") && validInterval(command.substring(9))) {
      Settings next = settings;
      next.hours = command.substring(9).toInt();
      http.end();
      const bool saved = next.hours == settings.hours || saveSettings(next, false);
      if (saved) settings.hours = next.hours;
      remote::preview = "";
      Serial.printf("Schedule %s, interval=%dh\n", saved ? "confirmed" : "save failed", settings.hours);
      // Report the persisted interval before sleeping. The follow-up response
      // supplies a fresh wake delay for the actual schedule, even on failure.
      wakeAt = sleepAt = 0;
      nextRenew = millis() + 3000;
      return;
    }
    const String wake = http.header("X-Knock-Wake-Seconds");
    long seconds = wake.toInt();
    if (!portal && settings.hours && seconds >= 300 && seconds <= settings.hours * 3600 && String(seconds) == wake) {
      wakeAt = millis() + seconds * 1000UL;
      sleepAt = millis() + 20000;
    }
  }
  if (lastHttp == HTTPC_ERROR_CONNECTION_REFUSED) connectionDetail = http.diagnose(tls);
  else if (lastHttp < 0) connectionDetail = HTTPClient::errorToString(lastHttp);
  Serial.printf("Knock renewal HTTP status: %d\n", lastHttp);
  http.end();
  nextRenew = millis() + (renewed ? RENEW_MS : RETRY_MS);
}
void setup() {
  pinMode(BUTTON, INPUT_PULLUP); pinMode(LED, OUTPUT); digitalWrite(LED, HIGH);
  Serial.begin(115200); delay(1500);
  if (!prefs.begin("knock", false)) { Serial.println("Storage unavailable"); return; }
  storageReady = true;
  // Radio entropy must be available before generating an encryption nonce.
  WiFi.persistent(false); WiFi.mode(WIFI_STA); WiFi.setAutoReconnect(false);
  if (esp_sleep_get_wakeup_cause() != ESP_SLEEP_WAKEUP_TIMER || !cycleId[0]) {
    randomSecret().substring(0, 16).toCharArray(cycleId, sizeof(cycleId));
    uptimeBase = 0;
    dnsCandidate[0] = 0;
    strcpy(dnsResult, "ready");
  }
  bootId = cycleId;
  testingDns = parseDns(String(dnsCandidate), trial);
  dnsCandidate[0] = 0;
  loadConfig();
  if (!storageReady) { reportStatus(); return; }
  WiFi.onEvent([](WiFiEvent_t, WiFiEventInfo_t info) {
    const unsigned reason = info.wifi_sta_disconnected.reason;
    if (reason != WIFI_REASON_ASSOC_LEAVE) disconnectReason = reason;
  }, ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
  if (settings.count) remote::begin();
  firstSetup = settings.count == 0;
  Serial.printf("Knocknock companion %s, flash %lu bytes. Hold BOOT for 3 seconds for setup.\n",
    VERSION, (unsigned long)ESP.getFlashChipSize());
  if (firstSetup) startPortal();
  else connectNetwork();
  configTime(0, 0, "pool.ntp.org", "time.cloudflare.com");
}
void loop() {
  uint32_t now = millis();
  if (rebootPending && (int32_t)(now - rebootAt) >= 0) ESP.restart();
  if (now - lastReport >= 10000) reportStatus();
  if (keyPending && !rebootPending) {
    // No Wi-Fi setup or credential writes until ownership is confirmed.
    for (int budget = 80; budget && Serial.available(); --budget) {
      char c = Serial.read();
      if (c == '\r') continue;
      if (c != '\n') {
        if (serialLine.length() < 80) serialLine += c;
        continue;
      }
      String id = keyBoardId();
      if (id.length() == 12 && serialLine == "KNOCK/1 ENABLE-KEY4 " + id &&
          vault::compatible(4) && prefs.putBool("trust-key4", true)) {
        Serial.println("KNOCK/1 KEY4 confirmed");
        restartSoon();
        break;
      }
      serialLine = "";
    }
  }
  if (!storageReady) { delay(50); return; }
  if (remote::testing) {
    if (now >= 160000 || digitalRead(BUTTON) == LOW) remote::finish(false);
    if (WiFi.status() == WL_CONNECTED) {
      if ((int32_t)(now - nextRenew) >= 0) renew();
    } else if (now - lastConnect >= 30000) {
      if (++network >= settings.count) remote::finish(false);
      WiFi.disconnect();
      connectNetwork();
    }
    delay(10);
    return;
  }
  if (digitalRead(BUTTON) == LOW) {
    if (!heldAt) heldAt = now;
    if (now - heldAt >= 3000) startPortal();
  } else heldAt = 0;
  if (portal) {
    serialSetup(); dns.processNextRequest(); web.handleClient();
    if (millis() - portalStart >= SETUP_MS) {
      web.stop(); dns.stop(); WiFi.softAPdisconnect(true); WiFi.mode(WIFI_STA);
      portal = false; pairing = ""; incoming = ""; qrParts = "";
      if (!firstSetup) connectNetwork();
    }
  }
  if (!portal && !firstSetup && !rebootPending) {
    // An operator at the USB port can test DNS without sending a second authorization request.
    // Keep the override in RAM, separate from the record saved by the local form.
    for (int n = 0; n < 64 && Serial.available(); ++n) {
      char c = Serial.read();
      if (c == '\r') continue;
      if (c != '\n') {
        if (serialLine.length() < 64) serialLine += c;
        continue;
      }
      if (serialLine == "KNOCK/1 TEST-CLOUDFLARE" && !testFallback &&
          settings.dns.mode == "auto" && settings.dns.fallback == "off" &&
          WiFi.status() == WL_CONNECTED && time(nullptr) >= 1700000000) {
        IPAddress result;
        String host = settings.url.substring(8, settings.url.indexOf('/', 8));
        if (host.indexOf(':') > 0) host.remove(host.indexOf(':'));
        bool ok = secureLookup("cloudflare", host.c_str(), result);
        Serial.println(ok ? "Cloudflare HTTPS test resolved " + result.toString() : "Cloudflare HTTPS test failed");
        if (ok) {
          testFallback = true;
          Serial.println("Cloudflare fallback test active for this boot only");
          if (lastHttp == HTTPC_ERROR_CONNECTION_REFUSED) nextRenew = millis();
        }
      }
      serialLine = "";
    }
    if (rebootPending) return;
    if (sleepAt && !heldAt && !identifyUntil && (int32_t)(millis() - sleepAt) >= 0) {
      sleepAt = 0;
      int32_t remaining = wakeAt - millis();
      if (remaining > 0 && esp_sleep_enable_timer_wakeup(uint64_t(remaining) * 1000ULL) == ESP_OK) {
        uptimeBase += (esp_timer_get_time() / 1000LL + remaining) / 1000LL;
        digitalWrite(LED, HIGH);
        WiFi.mode(WIFI_OFF);
        esp_deep_sleep_start();
      }
      if (dnsCandidate[0] || strcmp(dnsResult, "ready")) ESP.restart();
    }
    if (WiFi.status() == WL_CONNECTED) {
      if (!online) { online = true; reportStatus(); }
      if ((int32_t)(now - nextRenew) >= 0) renew();
    } else {
      if (online) { online = false; reportStatus(); }
      renewed = false;
      if (millis() - lastConnect >= 30000) {
        network = (network + 1) % settings.count;
        WiFi.disconnect();
        connectNetwork();
      }
    }
  }
  bool on = portal ? ((now / 250) % 2 == 0) : (renewed ? true : ((now / 1000) % 2 == 0));
  if (identifyUntil && !portal) {
    if ((int32_t)(millis() - identifyUntil) >= 0) identifyUntil = 0;
    else on = (millis() / 100) % 2 == 0;
  }
  digitalWrite(LED, on ? LOW : HIGH);
  delay(5);
}
