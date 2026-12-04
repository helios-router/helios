# Install HeliOS

Follow this guide to put HeliOS on a dedicated computer and open its dashboard from a wired laptop. Get that connection working first, then set up Wi-Fi in the [configuration guide](Configuration).

## What you need

- A 64-bit Intel or AMD computer that can boot in UEFI mode, with an Ethernet port, a drive you can erase, and a screen and keyboard for setup.
- A USB drive large enough for the installer image, and another computer with room to store the download and the extracted image. The download is a few gigabytes.
- A managed switch that supports **802.1Q VLANs**. Its settings let you split the switch into separate networks, each identified by a number.
- Your internet provider's modem or fiber box (sometimes called an ONT), Ethernet cables, and a computer to manage the router. An Ethernet adapter works for a laptop without an Ethernet port.
- For Wi-Fi, a separate access point that supports VLANs. You can add it after the wired setup works.

The standard setup expects your modem or fiber box to give HeliOS an internet address automatically. If your provider requires a broadband username and password (PPPoE), check how your internet equipment handles that before switching routers.

Keep your existing router and its settings available until HeliOS is working. You can install without internet and switch over the modem when you're ready to test. If you already run NixOS, see [adding HeliOS to an existing machine](Installation-Reference#add-helios-to-an-existing-nixos-machine).

## 1. Make the installer USB

1. Sign in to GitHub and open the [HeliOS build runs for the main branch](https://github.com/helios-router/helios/actions/workflows/ci.yml?query=branch%3Amain).
2. In a recent run, look for a successful **installer ISO** job. Download **helios-installer-iso** from **Artifacts** on the run summary. Downloads expire after 14 days. If no recent run has the download, see [how to build the installer](Installation-Reference#installer-image-and-disk-layout). [GitHub's artifact download guide](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)
3. Extract the downloaded archive to get the `.iso` file. Use a USB image writer to write that file to the USB drive. **Writing the image erases the USB drive**, so check that you selected the right drive.

## 2. Install on the router computer

1. Insert the USB drive, turn on the router computer, and choose the USB drive from its startup menu. If it shows a UEFI option for the drive, choose it. Select **Install HeliOS**.
2. If the installer finds internet, it offers to download updates. A standard install also works offline using the versions on the USB drive.
3. Pick the destination disk by checking its size and model. You can leave the filesystem at `ext4` and swap at `0`.
4. Keep the suggested router name `helios`, local domain `home.arpa` and admin name `admin`, or write down your own choices. You can leave the SSH public key blank for browser-based setup.
5. At the **trunk** prompt, select the router's Ethernet port that will connect to the managed switch. If there are several ports, match the hardware address shown by the installer to the one for that port. Leave the modem's **WAN VLAN** at `10` if you're following the switch settings below.
6. You can set up optional services later. Choose **no** for Tailscale and Remote access for now if you're setting up a local router. Offline installs can add [passkey sign-in](Passkey-Sign-In) once the router is online.
7. Review the summary. **Typing the disk name confirms that HeliOS can erase that entire disk.** Back up anything you need from it before confirming.
8. Set the admin password when prompted. You'll use it to sign in to the dashboard. Remove the USB drive at the reboot prompt, then confirm the reboot.

## 3. Set up the switch and access points

Use the switch's own setup screen. Start with three switch ports and write down which cable goes into each. Have the modem port settings in place before connecting the modem.

| Cable to | Switch port settings |
| --- | --- |
| Internet modem or fiber box | **Untagged** VLAN 10 only. Set the port's default VLAN (**PVID**) to 10. |
| HeliOS router's chosen Ethernet port | **Tagged** VLANs 10, 20, 30, 40, 50 and 99. A port that carries several tagged networks is often called a **trunk**. |
| Setup laptop | **Untagged** VLAN 20 only. Set its PVID to 20. This is the **Trusted** network. |

**Tagged** means the cable carries a VLAN number with the traffic. **Untagged** is what a device such as your laptop normally sends. The switch's **PVID** tells it which VLAN to use for that incoming untagged traffic. Your switch may call a port for a single untagged network an **access** port. If you picked a different WAN VLAN during installation, use that number in place of 10 on the modem and router switch ports.

Keep the modem's VLAN separate from your home devices and the switch's own management interface. Follow the switch manual for saving changes and keeping access to its setup screen.

You can add Wi-Fi after the wired connection works. See [wired devices and Wi-Fi](Configuration#wired-devices-and-wi-fi) for the access point settings.

## 4. Sign in and check the connection

1. Connect the laptop to the Trusted port and let it get a network address automatically. If it's also on another Wi-Fi network, disconnect from that Wi-Fi for this check.
2. Open `https://helios.home.arpa:9090` in your browser, using the router name and local domain you picked. If the name fails, try `https://10.20.0.1:9090`, the router's default address on Trusted. A new installation can show a certificate warning because the router uses a certificate it issued itself. Confirm you're on your own wired network and at the expected address before accepting it.
3. Sign in with the admin name and password from the installer. The **Overview** screen should open.
4. Check the internet status in **Overview**, then open a website from the laptop. If the dashboard opens but the internet is down, check that the modem's port is untagged on the WAN VLAN and that the router's switch port carries that same VLAN tagged. Your modem may need a restart after changing routers.

If neither dashboard address opens, check both cables, the laptop port's PVID and the router port's tagged VLAN 20. With the defaults, the laptop should get an address starting with `10.20.0.`. If you're using a different router name or network setup, use the address for that setup.

You're ready to [configure devices, Wi-Fi and sign-in](Configuration).

## Recovery shell

The installer USB also has a **Recovery shell** menu entry. See [recovery commands](Installation-Reference#recovery-shell) to reset a password or repair an installed system.
