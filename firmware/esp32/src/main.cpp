// SPDX-License-Identifier: MIT
// Knock companion: persistent configuration, physically enabled setup and HTTPS renewal.
#include <Arduino.h>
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
#include <mbedtls/base64.h>
#include <mbedtls/gcm.h>

constexpr char VERSION[] = "0.2.0";
constexpr int BUTTON = 9, LED = 8; // SuperMini: BOOT and active-low blue LED.
constexpr uint32_t SETUP_MS = 600000, RENEW_MS = 300000, RETRY_MS = 900000;
Preferences prefs;
WebServer web(80);
DNSServer dns;
String csrf;
bool portal = false, rebootPending = false, uploadAllowed = false, uploadOk = false;
uint32_t portalStart = 0, rebootAt = 0, nextRenew = 0, lastConnect = 0, heldAt = 0;
int lastHttp = 0;
bool renewed = false;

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
  String url, key, user, password, root, names[4], passwords[4];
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
  if (!validEndpoint(s.url) || s.key.length() != 64 || s.user.isEmpty() || s.user.length() > 32 ||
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
  for (String *field : {&s.url, &s.key, &s.user, &s.password, &s.root})
    if (!readField(record, at, *field)) return false;
  while (at < (int)record.length() && s.count < 4) {
    if (!readField(record, at, s.names[s.count]) || !readField(record, at, s.passwords[s.count])) return false;
    ++s.count;
  }
  return at == record.length() && validSettings(s);
}
bool saveSettings(const Settings &s) {
  if (!validSettings(s) || rebootPending) return false;
  String record;
  auto append = [&](const String &v) { record += String(v.length()) + ":" + v; };
  for (const String *field : {&s.url, &s.key, &s.user, &s.password, &s.root}) append(*field);
  for (int i = 0; i < s.count; ++i) { append(s.names[i]); append(s.passwords[i]); }
  Settings check;
  if (!decodeSettings(record, check) || check.count != s.count) return false;
  if (prefs.putBytes("config-v1", record.c_str(), record.length()) != record.length()) return false;
  pairing = "";
  restartSoon();
  return true;
}
void loadConfig() {
  if (!prefs.isKey("config-v1")) return;
  size_t n = prefs.getBytesLength("config-v1");
  if (n && n < 6000) {
    std::unique_ptr<char[]> buf(new char[n + 1]());
    if (prefs.getBytes("config-v1", buf.get(), n) == n && decodeSettings(String(buf.get()), settings)) return;
  }
  settings = Settings();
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
  html += "<p>Firmware " + String(VERSION) + ". Wi-Fi: " + String(WiFi.status() == WL_CONNECTED ? "connected" : "disconnected") + ". Last renewal HTTP status: " + String(lastHttp) + ".</p>";
  html += "<p>Setup closes after 10 minutes. Saved passwords and keys are never displayed.</p><form method='post' action='/save'><input type='hidden' name='csrf' value='" + csrf + "'>";
  html += "<label>Primary Wi-Fi name (2.4 GHz)<input name='ssid' maxlength='32' required value='" + escapeHtml(settings.names[0]) + "'></label>";
  html += F("<label>Wi-Fi password (blank keeps saved password)<input type='password' name='wifi' maxlength='63' autocomplete='new-password'></label><label><input style='width:auto' type='checkbox' name='open' value='1'> Open Wi-Fi network (clear password)</label>");
  html += "<label>Knock API URL<input name='url' required value='" + escapeHtml(settings.url) + "' placeholder='https://knock.example.com/api/v1/knock'></label>";
  html += F("<label>Device API key (blank keeps saved key)<input type='password' name='key' maxlength='64' autocomplete='new-password'></label><label>Root CA certificate (PEM; blank uses saved certificate or ISRG Root X1)<textarea name='ca' maxlength='4096'></textarea></label><button>Save and restart</button></form>");
  // SECURITY: the upload endpoint exists only during a physical setup window.
  html += "<h2>Firmware update</h2><p>Upload firmware.bin built for this board. Settings are retained. Only install firmware you trust.</p><form method='post' enctype='multipart/form-data' action='/update?csrf=" + csrf + "'><input type='file' name='firmware' accept='.bin' required><button>Install firmware</button></form>";
  web.send(200, "text/html", html);
}
void registerRoutes();
void startPortal() {
  if (portal) return;
  pairing = randomSecret(); nextPart = 1; qrParts = ""; incoming = ""; serialLine = "";
  portal = true; portalStart = millis(); csrf = randomSecret();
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

void connectNetwork() {
  lastConnect = millis();
  WiFi.begin(settings.names[network].c_str(), settings.passwords[network].c_str());
}
void renew() {
  // SECURITY: never bypass certificate validation or follow redirects with the bearer key.
  if (time(nullptr) < 1700000000) { Serial.println("Waiting for network time before HTTPS"); nextRenew = millis() + 30000; return; }
  WiFiClientSecure tls;
  tls.setCACert(settings.root.isEmpty() ? DEFAULT_CA : settings.root.c_str());
  tls.setHandshakeTimeout(15);
  HTTPClient http;
  http.setConnectTimeout(10000); http.setTimeout(10000);
  http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
  if (!http.begin(tls, settings.url)) { nextRenew = millis() + RETRY_MS; return; }
  http.addHeader("Authorization", "Bearer " + settings.key);
  lastHttp = http.POST("");
  renewed = lastHttp == 200;
  Serial.printf("Knock renewal HTTP status: %d\n", lastHttp);
  http.end();
  nextRenew = millis() + (renewed ? RENEW_MS : RETRY_MS);
}
void setup() {
  pinMode(BUTTON, INPUT_PULLUP); pinMode(LED, OUTPUT); digitalWrite(LED, HIGH);
  Serial.begin(115200); delay(1500);
  if (!prefs.begin("knock", false)) { Serial.println("Storage unavailable"); return; }
  loadConfig();
  firstSetup = settings.count == 0;
  WiFi.persistent(false); WiFi.mode(WIFI_STA); WiFi.setAutoReconnect(false);
  Serial.printf("Knocknock companion %s, flash %lu bytes. Hold BOOT for 3 seconds for setup.\n",
    VERSION, (unsigned long)ESP.getFlashChipSize());
  if (firstSetup) startPortal();
  else connectNetwork();
  configTime(0, 0, "pool.ntp.org", "time.cloudflare.com");
}
void loop() {
  uint32_t now = millis();
  if (rebootPending && (int32_t)(now - rebootAt) >= 0) ESP.restart();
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
    if (WiFi.status() == WL_CONNECTED) {
      if ((int32_t)(now - nextRenew) >= 0) renew();
    } else {
      renewed = false;
      if (millis() - lastConnect >= 30000) {
        network = (network + 1) % settings.count;
        WiFi.disconnect();
        connectNetwork();
      }
    }
  }
  bool on = portal ? ((now / 250) % 2 == 0) : (renewed ? true : ((now / 1000) % 2 == 0));
  digitalWrite(LED, on ? LOW : HIGH);
  delay(5);
}
