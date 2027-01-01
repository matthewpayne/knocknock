# Knocknock ESP32 companion — 0.7.0

A standalone companion for an ESP32-C3 SuperMini with 4 MB flash. Saves Wi-Fi and
Knock settings in nonvolatile flash, reconnects after outages and renews the
network's public IP through the existing Knock bearer-key API. Use **API keys → Add IoT device** on the matching Knocknock admin build for setup.
The device uses the ordinary renewal endpoint after provisioning. No desktop installer is required.
Version 0.2 uses a new settings record. Reprovision any 0.1 test board after flashing.

## Browser installation and updates

Use Knocknock Admin over HTTPS in desktop Chrome or Edge. Plug a 4 MB ESP32-C3
SuperMini directly into the computer with a USB data cable. Close Serial
Monitor and any other app using that port. The browser loads
[Espressif's esptool-js](https://github.com/espressif/esptool-js) and the two
firmware images from the management site. No browser extension is needed.

1. Choose **Devices → Install or Update Firmware via USB**. The same manager opens
   from a device card or **Add IoT device**. Selecting a device card does
   not select a physical board. Verify the MAC and the SuperMini model.
2. Click **Choose USB board**. If USB keeps reconnecting, hold **BOOT**,
   tap **RESET**, release **BOOT** and select **Advanced → Connect without reset** first.
   **Advanced → Inspect chip via USB** runs read-only diagnostics. Tap RESET
   when finished to return a configured board to normal operation.
3. Review the installed version, when identifiable, and the proposed action.
   A blank board can be installed directly. A single residual sector away
   from known boot and application headers may indicate an unused board.
   Its contents are unknown. No erase starts automatically.
4. For a recognized Knocknock image, update or reinstall to the inactive slot
   while preserving NVS. Check the downgrade warning before using an older
   package. If the layout, boot records or application markers are unfamiliar,
   the manager does not offer an in-place update.
5. For unrecognized or residual data, choose **Cancel**, **Erase** or
   **Erase and install**. Recognized installations keep destructive actions
   under **Erase options**. Both erase actions require acknowledgement and
   confirmation. Both remove firmware, settings, API
   credentials and Wi-Fi profiles from the board. Neither revokes server-side
   API keys nor clears eFuses. Revoke unused keys in Admin. Erase only leaves
   the board in download mode.
6. Keep the board powered during verification. After installation, tap RESET
   if necessary. Check credential protection before configuring a new board.
   After updating, refresh Devices to verify the next check-in.

The manager uses ESP32-C3 ROM commands for inspection, writes and verification.
It checks the full flash checksum after erasure and verifies an updated image
before switching boot records. Secure Boot, flash encryption and restricted
download modes are unsupported. Do not replace a custom HMAC-slot build with
the generic package.

### Local browser test

After packaging the build with `npm run firmware:package`, run
`npm run usb:local` from the repository root. Open
[the local USB manager](http://127.0.0.1:8787) in Edge or Chrome. The
loopback server serves only the manager and local firmware assets. Manual BOOT is selected by default. Use **Advanced → Inspect chip via USB**
to check the board without writing. Use the main button to start the guided installer. Stop the server with Ctrl+C.

The firmware is bundled with each published container. Replacing a container
does not flash connected boards. Check the package version before updating.
USB updates require physical access. The existing local Wi-Fi upload method
continues to accept the standalone application image.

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
requires an already configured board. Keep USB access private. Do not share
flash dumps or serial pairing replies.

## DNS resolution

Choose a resolver under **Add IoT device → DNS resolution**, or change it on
the board's authenticated setup page without replacing the API key.

| API hostname resolver | How it works |
| --- | --- |
| Automatic | Uses DHCP DNS first. New setups and profiles without DNS settings default to Cloudflare over HTTPS on failure. Saved choices, including Off, are preserved. |
| Cloudflare | DNS over HTTPS via 1.1.1.1 or 1.0.0.1 |
| Google | DNS over HTTPS via 8.8.8.8 or 8.8.4.4 |
| Custom | One or two IPv4 servers using ordinary unencrypted DNS |

Automatic and Custom can retry through one secure provider if local DNS,
TCP or TLS fails before sending the POST. This shares the API hostname with
the provider and can route traffic through your router's public address.
The board verifies the original API hostname on both paths. An HTTP response
including 401, 403 or 429 never triggers a retry. Secure lookup uses IPv4 A
records. NTP still needs working network DNS to establish time before HTTPS.

To test Automatic with Cloudflare for the current boot, send
`KNOCK/1 TEST-CLOUDFLARE` followed by a newline at 115200 baud after the clock
is ready. The test requires Automatic with fallback off. A successful lookup
enables fallback in RAM. Restart to discard it. Save the setting explicitly
on the setup page to keep it.

### Edit settings and Wi-Fi priority

Upgrade Knocknock first. After the board checks in, use
[Edit device](../../docs/PORTALS.md#edit-a-device) to adjust the full configuration
in one save. **Move up** and **Move down** also work during initial setup.
The board shares an encrypted preview containing network names, the destination,
the local username, custom DNS addresses, certificate type and a settings
fingerprint. Passwords, API keys and certificate contents are excluded.

The board stages an encrypted update in NVS and consumes it once on restart.
It checks the fingerprint before using saved passwords by original slot. It
tries each network for up to 30 seconds. A verified HTTPS check-in saves the
candidate, then the board restarts normally. A failed trial boots the previous
configuration. When changing DNS servers, the test disables secure fallback.
Use a strong, unique setup password and protect configuration backups.

### Older firmware · add a backup Wi-Fi network

Use [Add Wi-Fi network](../../docs/PORTALS.md#add-a-wi-fi-network-remotely)
while the board can still reach Knocknock. The board accepts one new 2.4 GHz
profile per command, up to four. It keeps the current connection and profile
order. Wait for the result before moving it. The new network can be out of
range when you save it. The board cannot verify its password until it connects.

The browser encrypts both fields with AES-256-GCM using a key derived from the
device setup password. The board validates the encrypted record and rejects
duplicates before writing. Storage protection follows the board's existing
hardware key configuration. Upgrade the server before the board so it can
read the new telemetry fields.

### Older firmware · remote DNS changes

In **Devices → IoT devices**, expand **Owner · Device**, choose **Change DNS**
and select **Queue DNS test**. The board picks it up on its next successful
check-in. Two short timer restarts isolate the test from cached DNS and
restore normal network state afterwards. The test uses the existing API
hostname, certificate checks and bearer key, with secure fallback disabled.
The candidate stays in volatile memory until an HTTP 200. Failed tests or
power loss before saving leave the previous settings in place. The result
appears on the card after the next successful report. This safeguard applies
to remote DNS changes. Local setup saves directly.

## Protecting stored credentials

An unprovisioned board reports **storage=plaintext** on serial. The setup transfer
is encrypted, but someone able to read flash could recover the saved credentials.

Hardware-backed protection requires a dedicated, read- and write-protected
HMAC_UP key already provisioned on the ESP32-C3. Firmware 0.8.0 recognizes
existing sealed KEY4 records. After a full erase, the hardware key survives
but its ownership information is lost. An occupied KEY4 blocks plaintext
setup. An incompatible key leaves storage locked.

With a dedicated protected KEY4, open the USB manager after normal startup and select **Advanced → Check credential protection**.
If prompted, select **Confirm dedicated KEY4**. Confirm ownership only if this board's KEY4 was
dedicated to Knocknock. The browser remembers the confirmed board MAC for
future reinstalls on the same origin and browser profile. A different origin,
cleared site data or a new browser may require confirmation again.
After restart, verify hardware protection before entering credentials. For
serial-only recovery, send `KNOCK/1 ENABLE-KEY4 <id>` at 115200 baud using
the 12-digit board ID from the pending status line. For an explicitly
dedicated slot, build with `KNOCK_HMAC_SLOT` set to its number.
No setup page, remote command or firmware in this repository programs eFuses.
Provisioning is irreversible and must be handled separately.

The firmware derives a board-specific AES-256-GCM key through the hardware
HMAC peripheral and authenticates the complete configuration before parsing.
On upgrade it writes and verifies the encrypted record before removing the old
NVS entry. If the key or record cannot be verified the device stops renewal.
Always use the same slot for updates. Older builds cannot read sealed records.
Deleting an NVS entry does not guarantee removal of previous flash contents.
Rotate credentials previously stored in plaintext. This protects the settings
record only. It does not enable full flash encryption or secure boot.

## Check-in schedule

Choose **Always connected** (default) or deep sleep every 1, 4, 6, 12 or 24 hours.
Select **Edit device → Unlock settings** on 0.7.0 or **Queue schedule** on older boards. The next successful
check-in delivers the change. Firmware 0.6.1 checks in again after three seconds
to confirm the saved schedule before sleeping. In the USB monitor,
`interval=0h` means always connected.
The server shortens sleep to leave 20 minutes before grant expiry. A 24-hour
grant therefore permits up to 23 hours 40 minutes between check-ins.
While asleep the board cannot detect IP changes or receive commands.
Press RESET, release it and then hold BOOT for three seconds to enter setup.
After an unsuccessful renewal or without a valid wake header, the board stays awake.
Scheduled wakes preserve the boot identifier and approximate uptime across sleep.

## Normal operation and status

For live logs, open **pioarduino → Monitor** in VS Code on the board's USB
port at 115200 baud. Check the firmware version, Wi-Fi profile, DNS resolver,
clock status and last HTTP status. USB can disappear during deep sleep.
To keep it awake for an update, press and release RESET, then hold BOOT
for three seconds as the firmware starts. Setup pauses renewals for up to
ten minutes. Close the monitor before uploading if the port is busy.

- Tries the saved networks in order, moving on after 30 seconds offline. Renews immediately after startup once Wi-Fi and network time are ready, then
  every **5 minutes** when always connected. Failures retry after **15 minutes**, except unavailable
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
- Open the pioarduino Serial Monitor at 115200 baud. Status repeats every
  10 seconds so you can attach after startup. Check the profile count, active
  profile, radio power and disconnect reason. A connected board reports its
  local IP, signal strength, clock readiness and last HTTP result.
- A zero HTTP result means no completed renewal yet. A 200 indicates success,
  401 an invalid or revoked key, 403 policy rejection or pause, 429 rate limiting
  and 503 a service problem. Negative values generally indicate connectivity
  or TLS errors. Check Wi-Fi, time and the correct CA. For a connection failure,
  firmware reports the TLS error when available. Otherwise it checks DNS and
  tests TCP reachability on the configured port without sending credentials.
- If you see `TLS error -30592`, the remote endpoint sent a fatal TLS alert.
  Check the public hostname and port, then compare the time of the attempt
  with the reverse proxy's TLS logs. The pinned C3 build supports TLS 1.2.
  A TLS 1.3-only listener cannot negotiate with this build. Check any client
  certificate requirement as well. Keep server certificate validation enabled.
  The bearer key is checked only after HTTPS connects.
- Open **Devices → IoT devices** in Knocknock Admin to see the last reported
  uptime, signal, profile number, firmware, DNS, storage and grant. Select
  **Refresh** for the latest snapshot. **Identify** flashes the LED for 30 seconds.
  **Restart** reboots the board. Commands expire one hour after queuing or the next expected check-in, whichever is later, and can be
  cancelled before delivery. See [device management](../../docs/PORTALS.md#iot-devices).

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
This board needs that setting for its setup network to be visible. Apply the
same limit after the station driver starts, before joining a saved network.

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
