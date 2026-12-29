// SPDX-License-Identifier: MIT
#pragma once
#include <mbedtls/sha256.h>

// The portal only sees ciphertext. Different authenticated contexts prevent a
// settings preview from being replayed as an edit or an add-network command.
namespace remote {
String preview, outcome;
bool testing = false, dnsChanged = false;
constexpr char stage[] = "edit-v1", result[] = "edit-result";
constexpr char viewContext[] = "Knocknock/view/v1", editContext[] = "Knocknock/edit/v1";

String base64(const uint8_t *bytes, size_t n) {
  size_t written = 0, cap = 4 * ((n + 2) / 3) + 1;
  std::unique_ptr<uint8_t[]> encoded(new uint8_t[cap]());
  if (mbedtls_base64_encode(encoded.get(), cap, &written, bytes, n)) return "";
  return String((const char*)encoded.get());
}

bool crypt(bool seal, uint8_t *blob, size_t n, uint8_t *plain, const char *context) {
  uint8_t key[32];
  int error = mbedtls_pkcs5_pbkdf2_hmac_ext(MBEDTLS_MD_SHA256,
    (const uint8_t*)settings.password.c_str(), settings.password.length(),
    blob, 16, 100000, sizeof(key), key);
  mbedtls_gcm_context ctx;
  mbedtls_gcm_init(&ctx);
  if (!error) error = mbedtls_gcm_setkey(&ctx, MBEDTLS_CIPHER_ID_AES, key, 256);
  mbedtls_platform_zeroize(key, sizeof(key));
  auto aad = (const uint8_t*)context;
  if (!error && seal) error = mbedtls_gcm_crypt_and_tag(&ctx, MBEDTLS_GCM_ENCRYPT, n,
    blob+16, 12, aad, strlen(context), plain, blob+28, 16, blob+28+n);
  else if (!error) error = mbedtls_gcm_auth_decrypt(&ctx, n, blob+16, 12, aad,
    strlen(context), blob+28+n, 16, blob+28, plain);
  mbedtls_gcm_free(&ctx);
  return error == 0;
}

String openRecord(const String &payload, const char *context) {
  size_t n = 0;
  if (payload.length() > 7600) return "";
  std::unique_ptr<uint8_t[]> bytes(new uint8_t[payload.length()]);
  if (mbedtls_base64_decode(bytes.get(), payload.length(), &n,
      (const uint8_t*)payload.c_str(), payload.length()) || n <= 44) return "";
  n -= 44;
  std::unique_ptr<uint8_t[]> plain(new uint8_t[n+1]());
  bool ok = crypt(false, bytes.get(), n, plain.get(), context) && !memchr(plain.get(), 0, n);
  String record = ok ? String((const char*)plain.get()) : String();
  mbedtls_platform_zeroize(plain.get(), n);
  return record;
}

// Bind slot references to the complete original record, including the API key.
String fingerprint() {
  String record = encodeSettings(settings);
  uint8_t hash[32];
  if (mbedtls_sha256((const uint8_t*)record.c_str(), record.length(), hash, 0)) return "";
  return base64(hash, sizeof(hash));
}

String snapshot() {
  if (preview.length()) return preview;
  String record;
  auto add = [&](const String &s) { record += String(s.length()) + ":" + s; };
  add(fingerprint()); add(settings.url); add(settings.user); add(settings.root.length() ? "custom" : "default");
  add(settings.dns.primary); add(settings.dns.secondary);
  for (int i = 0; i < settings.count; ++i) add(settings.names[i]);
  size_t n = record.length();
  std::unique_ptr<uint8_t[]> blob(new uint8_t[n+44]);
  esp_fill_random(blob.get(), 28);
  if (crypt(true, blob.get(), n, (uint8_t*)record.c_str(), viewContext))
    preview = base64(blob.get(), n+44);
  return preview;
}

// Blank secrets retain their original value. A password stays attached to
// its original SSID even if its priority changed.
bool apply(const String &payload) {
  String record = openRecord(payload, editContext);
  int at = 0;
  auto get = [&](String &s) { return readField(record, at, s); };
  Settings next;
  String version, hours, rootMode;
  if (!get(version) || !version.length() || version != fingerprint() ||
      !get(hours) || !validInterval(hours) || !get(next.dns.mode) || !get(next.dns.primary) ||
      !get(next.dns.secondary) || !get(next.dns.fallback) || !get(next.url) || !get(next.key) ||
      !get(next.user) || !get(next.password) || !get(rootMode) || !get(next.root)) return false;
  next.hours = hours.toInt();
  if (next.url != settings.url && (!next.key.length() || next.key.equalsIgnoreCase(settings.key))) return false;
  if (!next.key.length()) next.key = settings.key;
  if (!next.password.length()) next.password = settings.password;
  if (rootMode == "keep") next.root = settings.root;
  else if (rootMode == "default") next.root = "";
  else if (rootMode != "replace" || !next.root.length()) return false;
  while (at < (int)record.length() && next.count < 4) {
    int i = next.count++;
    String slot;
    if (!get(slot) || !get(next.names[i]) || !get(next.passwords[i])) return false;
    if (!next.passwords[i].length()) {
      int old = slot.toInt() - 1;
      if (old < 0 || old >= settings.count || settings.names[old] != next.names[i]) return false;
      next.passwords[i] = settings.passwords[old];
    }
  }
  if (at != (int)record.length() || !validSettings(next)) return false;
  dnsChanged = settings.dns.mode != next.dns.mode || settings.dns.primary != next.dns.primary ||
    settings.dns.secondary != next.dns.secondary;
  settings = next;
  return true;
}

// Consume the encrypted candidate before the first connection attempt.
// A reset, timeout or failed test boots the untouched last working record.
void begin() {
  outcome = prefs.isKey(result) ? prefs.getString(result) : "ready";
  if (!prefs.isKey(stage)) return;
  // NVS strings have a smaller limit than a certificate-bearing edit.
  size_t size = prefs.getBytesLength(stage);
  if (size > 7600) size = 0;
  std::unique_ptr<char[]> payload(new char[size+1]());
  bool read = size && prefs.getBytes(stage, payload.get(), size) == size;
  if (!prefs.remove(stage) || !read || !apply(String(payload.get()))) {
    outcome = "invalid";
    return;
  }
  testing = true;
}

void finish(bool verified) {
  bool saved = verified && saveSettings(settings, false);
  prefs.putString(result, saved ? "saved" : "rollback");
  ESP.restart();
}
} // namespace remote

