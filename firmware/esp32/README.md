# Knocknock ESP32 companion — 0.2.0

A standalone companion for an ESP32-C3 SuperMini with 4 MB flash. Saves Wi-Fi and
Knock settings in nonvolatile flash, reconnects after outages and renews the
network's public IP through the existing Knock bearer-key API. Use **API keys → Add IoT device** on the matching Knocknock admin build for setup.
The device uses the ordinary renewal endpoint after provisioning. No desktop installer is required.
Version 0.2 uses a new settings record. Reprovision any 0.1 test board after flashing.

## Tools and first flash

Use the same **VS Code + pioarduino IDE** workflow as
[mpayneSC/DiGi_Hami](https://github.com/mpayneSC/Digi_Hami). This project pins the
same pioarduino platform version and uses the same C3 USB CDC build settings.
Do not enable both pioarduino IDE and PlatformIO IDE extensions together.

1. Open **this folder** (`firmware/esp32`) in VS Code, rather than the Knock root.
2. Connect a spare SuperMini with a **USB-C data cable**. No external programmer
   is required for the board's native USB connection.
3. Let pioarduino install dependencies, then click **Upload**.
4. Open **Serial Monitor**, 115200 baud. Press RESET if startup messages were
   missed. It prints the flash size and setup network. Close Serial Monitor before using
   the browser. There is no filesystem upload step.
5. If upload cannot connect: hold **BOOT**, press/release **RESET**, release BOOT,
   then retry Upload. Press RESET after flashing if the application does not run.
   This button combination is for flashing; entering setup uses BOOT *after*
   normal startup.

Command-line equivalents, from this folder:

```sh
pio run
pio run -t upload
pio device monitor -b 115200
```

Use `pio device list` and `pio run -t upload --upload-port COM5` if Windows has
several serial devices; substitute the actual port. A driver is normally not
needed for native C3 USB on current Windows; check the data cable and Device
Manager first. Flash-size output must match the assumed 4 MB layout before OTA
is used. Flashing this replaces any existing hamster firmware on that board.

## First setup over USB

1. Open Knocknock Admin over HTTPS in desktop Edge or Chrome. Plug in the flashed
   SuperMini with a data cable. A fresh board starts a ten-minute pairing window.
   To reopen it, hold **BOOT** for three seconds after startup.
2. Choose **API keys → Add IoT device → Connect device**. Choose the board's port.
   The browser can count previously approved matching ports. First use requires a
   selection. The default filter looks for Espressif USB Serial/JTAG (303A:1001).
   If using a different adapter, enable **Show all ports** and select only the
   intended board. A protocol check confirms compatibility, not device identity.
3. Enter a unique key name and select the permitted apps or an associated user.
   To reuse a dedicated key, expand **Existing key or custom root certificate**.
   Reuse keeps the key's existing permissions. The default API destination uses
   the public portal origin and port, for example `https://knock.example.com/api/v1/knock`.
   Leave the certificate blank for ISRG Root X1 or paste a trusted root CA in PEM
   format. Never paste a private key. HTTPS and hostname verification stay enabled.
4. Choose a local username and unique device password (12–63 printable ASCII
   characters). This password also protects the board's future setup Wi-Fi.
   Enter up to four password-protected 2.4 GHz networks in preferred order.
5. Select **Send settings**. Wait for **Device configured** before disconnecting.
   This confirms a flash save. Check the blue LED or **Audit** for the first
   successful renewal. If transfer fails after key creation, copy the displayed
   key for the retry or revoke it. The server cannot redisplay it later.

## Optional phone transfer

Choose **Scan encrypted QR with a phone** after connecting the board. Alternatively,
send `KNOCK/1 HELLO` with a newline in Serial Monitor during setup. Copy only the
32 hexadecimal characters following `KNOCK/1 READY` into **Manual QR pairing**.
Keep that code private. Select **Generate QR** and keep the board powered.

Join the board's **Knock-XXXX** network. First setup has no Wi-Fi or page password.
Stay connected without internet. Use the phone's camera to open each QR link in
order. Wait for confirmation before scanning the next part. Longer certificates
can require several scans. The last part saves and restarts automatically.
If the phone refuses local DNS or QR links, open **http://192.168.4.1/pair** and
paste the encrypted transfer under **Camera or DNS problems?** from the admin dialog.
The local DNS name **http://knock.lan** works only while connected to the setup
network. Use HTTP locally. The device's renewal endpoint still requires HTTPS.

The browser encrypts a versioned settings record with AES-GCM using a fresh
USB pairing secret for this window. Only encrypted data goes to the QR renderer.
Closing the window, restarting or saving invalidates the pairing secret. The open
first-run network accepts only authenticated provisioning packets. Firmware upload
requires an already configured board. Keep USB access private. Settings are stored
in NVS without flash encryption. Do not share flash dumps or serial pairing replies.

## Normal operation and status

- Tries the saved networks in order, moving on after 30 seconds offline. Renews immediately after startup once Wi-Fi and network time are ready, then
  every **5 minutes**. Failures retry after **15 minutes**, except unavailable
  network time, which retries after 30 seconds. API requests have bounded timeouts.
- Requires DNS, outbound HTTPS and NTP (UDP 123). Uses `pool.ntp.org` and
  `time.cloudflare.com` to set time for TLS validation.
- Keep Knock's authorization lifetime above 5 minutes with room for outages.
  The existing minimum of one hour provides room for retries.
- Give every board its own API key. Multiple boards sharing one key on different
  networks would move the same authorization back and forth.
- Blue LED: **solid** = last renewal succeeded; **slow blink** = not yet renewed
  or last attempt failed; **fast blink** = setup mode. These represent the last
  result, not a live verification of server-side authorization. Some clones have
  different LED wiring; USB logs are authoritative.
- Serial prints HTTP status only: 200 success; 401 invalid/revoked key; 403 policy
  rejection/pause; 429 rate limit; 503 server problem. Negative values generally
  indicate connectivity or TLS errors. Check Wi-Fi, time and the correct CA.
- Knock's existing API audit records show successful renewals if enabled. This
  release does not add a dedicated device management screen to the server.

## Change settings or update firmware

After normal startup, hold **BOOT for 3 seconds**. Join the setup Wi-Fi and open
**http://knock.lan/** or **http://192.168.4.1/**. Use the device username and
password. Use USB again to replace the full profile list or change the device login.
The local form edits the primary Wi-Fi entry and preserves the others. The setup window closes after **10 minutes** and is disabled
during normal operation. Renewals pause while setup is open; saved settings are
not erased. If Wi-Fi credentials are wrong, use this button procedure to fix them.
A connection failure never automatically exposes the setup access point.

Blank password/key/certificate fields keep the saved values; select **Open Wi-Fi
network** only to intentionally clear the Wi-Fi password. To change root CAs,
paste the replacement PEM. To restore the built-in root after a custom root,
paste ISRG Root X1 explicitly.

For an update, build the new version and upload
`.pio/build/esp32-c3-supermini/firmware.bin` under **Firmware update**. The layout
has two OTA application slots. A failed/incomplete transfer does not activate the
new image. This release does **not** implement automatic rollback if a complete
but faulty image boots, firmware signatures, GitHub update polling or unattended
updates. Only install a binary you built or obtained from a trusted source.
USB flashing is the recovery path.

## Build verification

Build with `pio run` and verify the application fits the 1,966,080-byte OTA slot.
Keep `WiFi.setTxPower(WIFI_POWER_8_5dBm)` immediately after `WiFi.softAP(...)`.
This board needs that setting for its setup network to be visible.

## Hardware acceptance check

Compilation is a software check, not a board test. Before leaving a unit deployed:

1. Configure a device-specific test key and confirm HTTP 200 and an audit renewal.
2. Unplug/replug it and confirm it reconnects without setup or credential entry.
3. Turn off the first network and confirm fallback to the second. Repeat setup
   by QR, confirm the saved transfer cannot be replayed in a new setup window,
   and verify that the open first-run network cannot install firmware.
4. Revoke the test key; confirm failure indication and no continued authorization
   from that key. Remember another key may independently authorize the same IP.
5. Open setup with BOOT; check that wrong credentials cannot access the page,
   saved secrets are not displayed and the window closes automatically.
6. Upload a trusted firmware.bin; confirm saved settings persist and renewal
   resumes. Test USB recovery before deploying remotely.

The device authorizes the public address seen by Knock. It must use the same
internet egress as the clients it is meant to authorize. VPNs, IPv6 and shared
ISP NAT can affect that assumption.
