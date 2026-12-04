# Updates and Security

Use Photosphere to review and install updates on a router set up with the HeliOS installer. Pick a time when a brief interruption to the internet is okay for your household.

## Update from the dashboard

1. In **System → Updates**, select **Check for updates**. You can also use the **Updates** card on **Overview**.
2. If an update is available, read **What's new** on **System → Updates**. From **Overview**, the **What's new** link takes you there. Apply and keep any pending settings, or discard them, before starting the update.
3. Select **Install update**, confirm the prompt, and wait until the confirmation countdown starts. Check you can still open the dashboard and use the internet from a device on your network.
4. Select **Keep update** within two minutes. Select **Revert now**, or let the countdown run out, to return to the previous version.
5. If **Overview** says **Reboot to finish an update**, select **Reboot now** when you can take a brief outage. To set a window for reboots required by updates, use **System → Updates → Maintenance**, then save, apply, and keep the setting.

If the dashboard says your router is updated by hand, see the [update and security reference](Update-and-Security-Reference#updating-a-router). [Update controls and reboot scheduling](Page-Updates)

## Get back in after a problem

- If access drops during an apply or update, give HeliOS time to finish rebuilding and then wait for the two-minute confirmation window to expire. Reconnect your computer to its usual network and try again.
- If the router stops working after a restart, connect a screen and keyboard and choose an earlier system from the router's startup menu.
- If you can't sign in, follow the [passkey lockout instructions](Passkey-Sign-In#locked-out) or use the [installer's recovery shell](Installation-Reference#recovery-shell) to reset the admin password.
- To bring back an earlier set of dashboard settings, apply or discard any edits you want to resolve first. Open **Insights → Activity & history**, choose **Restore** next to an older entry, then review and apply the restored settings. [What Restore brings back](Page-History#restore)

## Reporting a vulnerability

Use **Security → Report a vulnerability** in the GitHub repository to share security issues privately. [HeliOS security policy](https://github.com/helios-router/helios/security/policy)

The [update and security reference](Update-and-Security-Reference) covers command-line updates, built-in protections and the checks run on changes to HeliOS.
