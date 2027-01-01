// SPDX-License-Identifier: MIT
// Application record protection. This firmware never programs eFuses.
#pragma once
#include <esp_efuse.h>
#include <esp_hmac.h>
#include <mbedtls/platform_util.h>

#ifndef KNOCK_HMAC_SLOT
#define KNOCK_HMAC_SLOT -1
#endif

namespace vault {
inline int slot = KNOCK_HMAC_SLOT;
static_assert(KNOCK_HMAC_SLOT >= -1 && KNOCK_HMAC_SLOT <= 5, "Select a dedicated HMAC key slot or -1");
constexpr char plain[] = "config-v1";
constexpr char sealed[] = "sealed-v1";
constexpr char context[] = "Knocknock/ESP32/settings/v1";
constexpr size_t nonceSize = 12, tagSize = 16, overhead = nonceSize + tagSize;

inline bool compatible(int index) {
  if (index < 0 || index > 5) return false;
  auto block = static_cast<esp_efuse_block_t>(EFUSE_BLK_KEY0 + index);
  return esp_efuse_get_key_purpose(block) == ESP_EFUSE_KEY_PURPOSE_HMAC_UP &&
    esp_efuse_get_key_dis_read(block) && esp_efuse_get_key_dis_write(block);
}

inline bool protectedKey(int index, uint8_t *key) {
  if (!compatible(index)) return false;
  return esp_hmac_calculate(static_cast<hmac_key_id_t>(index), context, sizeof(context)-1, key) == ESP_OK;
}

// SECURITY: encrypt the entire record and authenticate it before decoding any fields.
inline bool crypt(bool encrypt, uint8_t *blob, size_t length, uint8_t *text) {
  uint8_t key[32] = {};
  mbedtls_gcm_context ctx;
  mbedtls_gcm_init(&ctx);
  bool ready = protectedKey(slot, key) &&
    mbedtls_gcm_setkey(&ctx, MBEDTLS_CIPHER_ID_AES, key, 256) == 0;
  mbedtls_platform_zeroize(key, sizeof(key));
  int rc = -1;
  if (ready) {
    auto data = blob + nonceSize;
    auto tag = data + length;
    if (encrypt) {
      esp_fill_random(blob, nonceSize);
      rc = mbedtls_gcm_crypt_and_tag(&ctx, MBEDTLS_GCM_ENCRYPT, length, blob, nonceSize,
                                    nullptr, 0, text, data, tagSize, tag);
    } else {
      rc = mbedtls_gcm_auth_decrypt(&ctx, length, blob, nonceSize, nullptr, 0,
                                    tag, tagSize, data, text);
    }
  }
  mbedtls_gcm_free(&ctx);
  return rc == 0;
}

inline bool read(Preferences &prefs, String &record) {
  const bool encrypted = prefs.isKey(sealed);
  const char *name = encrypted ? sealed : plain;
  size_t size = prefs.getBytesLength(name);
  if (!size || size > 6000 + overhead) return false;
  std::unique_ptr<uint8_t[]> blob(new uint8_t[size + 1]());
  if (prefs.getBytes(name, blob.get(), size) != size) return false;
  if (!encrypted) {
    record = (const char*)blob.get();
    return record.length() == size;
  }
  if (size <= overhead) return false;
  size_t length = size - overhead;
  std::unique_ptr<uint8_t[]> decoded(new uint8_t[length + 1]());
  if (!crypt(false, blob.get(), length, decoded.get())) return false;
  record = (const char*)decoded.get();
  mbedtls_platform_zeroize(decoded.get(), length);
  return record.length() == length;
}

inline bool write(Preferences &prefs, const String &record) {
  size_t length = record.length();
  if (!length || length > 6000) return false;
  if (slot < 0) {
    return !prefs.isKey(sealed) && prefs.putBytes(plain, record.c_str(), length) == length;
  }
  size_t size = length + overhead;
  std::unique_ptr<uint8_t[]> blob(new uint8_t[size]);
  if (!crypt(true, blob.get(), length, (uint8_t*)record.c_str()) ||
      prefs.putBytes(sealed, blob.get(), size) != size) return false;
  String check;
  if (!prefs.isKey(sealed) || !read(prefs, check) || check != record) return false;
  return !prefs.isKey(plain) || prefs.remove(plain);
}
} // namespace vault
