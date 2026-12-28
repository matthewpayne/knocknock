// SPDX-License-Identifier: MIT
// Resolve the API hostname without exposing the bearer key to DNS providers.
#pragma once
#include <esp_crt_bundle.h>
#include <esp_http_client.h>
#include <cJSON.h>

struct Resolver {
  String mode = "auto", primary, secondary, fallback = "cloudflare";

  static bool secure(const String &name) { return name == "cloudflare" || name == "google"; }
  static bool address(const String &text, IPAddress &ip) {
    return ip.fromString(text) && ip.type() == IPv4 && ip.toString() == text && ip[0] && ip[0] < 224;
  }
  bool valid() const {
    IPAddress ip;
    if (fallback != "off" && !secure(fallback)) return false;
    if (mode == "custom") return address(primary, ip) && (!secondary.length() || address(secondary, ip));
    return !primary.length() && !secondary.length() && (mode == "auto" || (secure(mode) && fallback == "off"));
  }
  bool customServers() const {
    if (mode != "custom") return true;
    IPAddress a, b;
    if (!address(primary, a)) return false;
    if (secondary.isEmpty()) b = a;
    else if (!address(secondary, b)) return false;
    return WiFi.STA.dnsIP(0, a) && WiFi.STA.dnsIP(1, b) && WiFi.STA.dnsIP(2, b);
  }
};

inline String dnsName(const char *name) {
  String value(name ? name : "");
  value.toLowerCase();
  if (value.endsWith(".")) value.remove(value.length() - 1);
  return value;
}

// Accept only A records for the requested name or its bounded CNAME chain.
inline bool readAnswer(const char *body, const char *host, IPAddress &result) {
  std::unique_ptr<cJSON, decltype(&cJSON_Delete)> root(cJSON_Parse(body), cJSON_Delete);
  auto status = cJSON_GetObjectItemCaseSensitive(root.get(), "Status");
  auto answers = cJSON_GetObjectItemCaseSensitive(root.get(), "Answer");
  if (!cJSON_IsNumber(status) || status->valuedouble != 0 || !cJSON_IsArray(answers) ||
      cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(root.get(), "TC"))) return false;
  String expected = dnsName(host);
  for (int hop = 0; hop < 8; ++hop) {
    String next;
    for (auto a = answers->child; a; a = a->next) {
      auto name = cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(a, "name"));
      auto data = cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(a, "data"));
      auto type = cJSON_GetObjectItemCaseSensitive(a, "type");
      if (!name || !data || !cJSON_IsNumber(type) || dnsName(name) != expected) continue;
      if (type->valueint == 1 && Resolver::address(data, result)) return true;
      if (type->valueint == 5) next = dnsName(data);
    }
    if (next.isEmpty()) break;
    expected = next;
  }
  return false;
}

inline bool secureLookup(const String &provider, const char *host, IPAddress &result) {
  if (!Resolver::secure(provider) || !host || !*host || strlen(host) > 253) return false;
  for (const char *p = host; *p; ++p)
    if (!isalnum((unsigned char)*p) && *p != '-' && *p != '.') return false;
  const bool google = provider == "google";
  const char *name = google ? "dns.google" : "cloudflare-dns.com";
  const char *ips[] = {google ? "8.8.8.8" : "1.1.1.1", google ? "8.8.4.4" : "1.0.0.1"};
  for (auto ip : ips) {
    // A fixed IP bootstraps HTTPS without asking the failing local resolver.
    String url = String("https://") + ip + (google ? "/resolve?name=" : "/dns-query?name=") + host + "&type=A";
    esp_http_client_config_t cfg = {};
    cfg.url = url.c_str();
    cfg.common_name = name;
    cfg.crt_bundle_attach = esp_crt_bundle_attach;
    cfg.timeout_ms = 6000;
    cfg.disable_auto_redirect = true;
    esp_http_client_handle_t request = esp_http_client_init(&cfg);
    if (!request) return false;
    bool ok = false;
    if (esp_http_client_set_header(request, "Host", name) == ESP_OK &&
        esp_http_client_set_header(request, "Accept", "application/dns-json") == ESP_OK &&
        esp_http_client_open(request, 0) == ESP_OK && esp_http_client_fetch_headers(request) >= 0 &&
        esp_http_client_get_status_code(request) == 200) {
      std::unique_ptr<char[]> body(new char[4097]());
      int n = esp_http_client_read_response(request, body.get(), 4096);
      ok = n > 0 && n < 4096 && esp_http_client_is_complete_data_received(request) &&
           readAnswer(body.get(), host, result);
    }
    esp_http_client_cleanup(request);
    if (ok) return true;
  }
  return false;
}

// Override only address selection. HTTPClient still builds the Host header from
// the original URL. Both SNI and certificate verification use the API hostname.
class ApiTransport : public WiFiClientSecure {
  const Resolver &dns;
  const char *root;
  bool join(IPAddress ip, uint16_t port, const char *host, const char *source) {
    lastAddress = ip;
    Serial.printf("API DNS %s -> %s\n", source, ip.toString().c_str());
    return WiFiClientSecure::connect(ip, port, host, root, nullptr, nullptr);
  }
public:
  String failure;
  IPAddress lastAddress;
  ApiTransport(const Resolver &resolver, const char *ca) : dns(resolver), root(ca) {}
  using WiFiClientSecure::connect;
  int connect(const char *host, uint16_t port, int32_t timeout) override {
    _timeout = timeout;
    IPAddress ip;
    if (ip.fromString(host)) return join(ip, port, host, "literal");
    if (!Resolver::secure(dns.mode)) {
      if (dns.customServers() && Network.hostByName(host, ip)) {
        if (join(ip, port, host, dns.mode.c_str())) return 1;
        if (dns.fallback == "off") return 0;
        stop();
      } else if (dns.fallback == "off") {
        failure = "DNS lookup failed for API host";
        return 0;
      }
      Serial.println("API connection failed. Trying secure DNS fallback.");
    }
    const String &provider = Resolver::secure(dns.mode) ? dns.mode : dns.fallback;
    if (!secureLookup(provider, host, ip)) {
      failure = "Secure DNS failed: " + provider;
      return 0;
    }
    return join(ip, port, host, provider.c_str());
  }
};

