# Configure your router

Start here once you can sign in to Photosphere, the HeliOS dashboard. If you still need to open it, follow [Install HeliOS](Installation).

## 1. Name the computer you're using

In **Devices → Clients**, find the computer you're using to set up the router. Choose **Name it**, give it a name like `my-laptop`, select the network it's connected to (**Trusted** if you followed the install guide), and save. Apply the change using the steps below. HeliOS reserves a local address for that device.

Name your own computer first. On a standard USB install, applying the first named device on a network with admin access activates the unnamed-device restriction. Unnamed devices on Trusted, Family and Mgmt are then limited to basic network services and filtered internet where their network permits it. They lose access to router administration and to other local networks. If you lose dashboard access after applying, reconnect the laptop so it can request its reserved address, then reopen the dashboard. [Device naming and restrictions](Page-Devices#the-restriction-banner)

### How to save and apply changes

1. **Save** queues the edit. Look for the pending changes indicator at the top of the screen.
2. Select **Apply** at the top of the dashboard, or **Apply changes** in the pending list. Wait for the countdown to start. The changes are now live.
3. Check that the dashboard still opens and that the setting works as intended. Select **Keep changes** within two minutes. Select **Revert now**, or let the timer run out, to return to the last saved setup.

Use this sequence after each group of settings you want to test. The dashboard marks actions that take effect immediately. [Apply controls and exceptions](Page-Header-and-Navigation#pending-changes)

## 2. Put devices on the right network

Open **Networks** to see the defaults. Switch to **Advanced** to see Mgmt. Start with these networks and change them once your equipment is connected and working.

| Network | VLAN | What it's for |
| --- | --- | --- |
| Trusted | 20 | Your own computers or phones that need to manage the router. |
| Family | 30 | Everyday devices that need internet access and filtering but don't need router admin access. |
| IoT | 40 | Smart plugs, cameras and other connected gadgets. |
| Strict | 50 | Devices that need tighter network access. To use the Strict DNS filtering preset here, assign that profile separately. |
| Mgmt | 99 | Managing equipment such as a switch or access point. Has router admin access and no internet access by default. |

To make a guest network, open **Networks**, select **Add network**, choose the **Guest** role, and give it an unused VLAN number and subnet. For example, on a default setup you can use interface name `guest`, VLAN `70`, and enter `10.70.0` in **Subnet**. Add the guest VLAN as **tagged** on the switch port connected to the router. Then follow the wired or Wi-Fi steps below for the guest devices. Apply and confirm from Trusted. The **Who can reach whom** table in **Networks** shows which networks can start connections to each other. [Network roles and options](Page-Networks)

### Wired devices and Wi-Fi

- **Wired devices.** On your switch, set the device's port to **untagged** on the chosen VLAN and set its PVID to the same number. For example, use VLAN and PVID 40 for a wired smart-home hub on IoT.
- **Wi-Fi.** In your access point's settings, create a Wi-Fi name and assign it to a VLAN. For example, assign a Family Wi-Fi name to VLAN 30. On the switch port that connects to the access point, carry VLAN 30 **tagged**. Repeat for each Wi-Fi network you want. Follow the access point's instructions for its own management connection.
- **Check each new connection.** Join the Wi-Fi network or plug a device into the port you set up, look for the device in **Devices → Clients**, and test internet access if the network allows it. Keep the wired Trusted port handy while you make changes.

In Photosphere, **Devices → Advanced → Hardware** can generate a checklist for your switch and access points. Enter the settings on each device's own setup screen. For access points that support several passwords on one Wi-Fi name, see [Wi-Fi passwords and VLANs](Wi-Fi-Passwords-and-VLANs).

## 3. Set up filtering

HeliOS includes a filter called AdGuard Home. A **DNS Profile** decides which internet names a network or device can look up. For example, a profile can block domains used by ads, trackers or adult sites.

1. Open **Networks**, switch to **Advanced**, then open **DNS & filtering**.
2. Review the **Default** profile or edit a preset such as **Family** or **Kids**. Use **Manage filtering here** to choose the protections you want for an AdGuard profile.
3. Go back to **Networks**, choose **Edit** for a network, and pick its **DNS Profile**. To make an exception for one device, choose a profile for it in **Devices → Clients**.
4. Save and apply. Test from a device that uses the profile, then select **Keep changes**.

[DNS profiles and filtering options](Page-Filtering)

## 4. Protect your admin sign-in and back up

- Open **System → Account & sign-in** to set up a [passkey](Passkey-Sign-In) using a phone, computer, password manager or security key. Follow the card's setup steps, including setting up a certificate your browser trusts. Try signing in from a private window before choosing **Require at sign-in**.
- If you prefer an authenticator app, select **Use a code at Cockpit sign-in** on the **Admin account** card while passkey sign-in is optional. Save the recovery codes somewhere you can reach if you lose your phone. [Account and sign-in options](Page-Account)
- Open **Insights → Activity & history** and select **Back up now**. To keep a copy of the configuration that survives a drive failure, follow the private off-site backup instructions and check for **Pushed to git remote** on the Backups card. [Backup contents and off-site setup](Page-History#backups-card)

For maintenance, see [Updates and Security](Updates-and-Security). For optional features, use the [Photosphere page guide](Photosphere) or [Heliosphere remote access guide](Heliosphere). For settings managed by hand, see the [configuration reference](Configuration-Reference).
