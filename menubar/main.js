const { menubar } = require('menubar');
const path = require('path');
const { app, ipcMain, nativeImage, Menu, Notification, powerMonitor, session, systemPreferences } = require('electron');
// Spoken replies play after an async fetch, which can lose the click's user-gesture
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const mb = menubar({
    index: `file://${path.join(__dirname, 'index.html')}`,
    browserWindow: {
        width: 420,
        height: 640,
        resizable: false,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false
        }
    },
    preloadWindow: true,
    showDockIcon: false,
    icon: path.join(__dirname, 'assets', 'iconTemplate.png')
});

mb.on('ready', () => {
    console.log('Iris menubar app is ready!');

    // Allow the renderer to use the microphone (voice commands); deny everything else
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
        callback(permission === 'media');
    });

    // Launch Iris on Mac startup
    app.setLoginItemSettings({ openAtLogin: true });

    // Create right-click context menu
    const contextMenu = Menu.buildFromTemplate([
        {
            label: 'Quit Iris',
            click: () => {
                mb.app.quit();
            }
        }
    ]);

    mb.tray.on('right-click', () => {
        mb.tray.popUpContextMenu(contextMenu);
    });
});

// IPC handler: renderer sends notification requests here
ipcMain.on('show-notification', (event, { title, body }) => {
    const notif = new Notification({ title, body });
    notif.show();
});

// Reminder notifications: "Done" and "Snooze 10 min" buttons. Clicking the notification opens Iris.
// Kept in a map so they aren't garbage-collected (their button handlers would stop firing).
const liveReminders = new Map();
ipcMain.on('show-reminder', (event, { id, title, body }) => {
    const old = liveReminders.get(id);
    if (old) old.close();
    const notif = new Notification({
        title,
        body,
        actions: [{ type: 'button', text: 'Done' }, { type: 'button', text: 'Snooze 10 min' }],
        closeButtonText: 'Close'
    });
    const send = (action) => mb.window && mb.window.webContents.send('reminder-action', { id, action });
    notif.on('action', (_e, index) => send(index === 0 ? 'done' : 'snooze'));
    notif.on('click', () => { mb.showWindow(); send('open'); });
    notif.on('close', () => liveReminders.delete(id));
    liveReminders.set(id, notif);
    notif.show();
});

mb.on('after-create-window', () => {
    // Uncomment to open devtools for debugging
    // mb.window.webContents.openDevTools({ mode: 'detach' });
});

// Handle refresh request from renderer
ipcMain.on('refresh-events', () => {
    mb.window.webContents.send('do-refresh');
});

// When Mac wakes from sleep, tell renderer to check notifications immediately
mb.on('ready', () => {
    powerMonitor.on('resume', () => {
        if (mb.window) {
            mb.window.webContents.send('system-wake');
        }
    });
});

// Renderer asks for mic access before the first recording (shows the macOS prompt once)
ipcMain.handle('request-mic', async () => {
    if (process.platform !== 'darwin') return true;
    const status = systemPreferences.getMediaAccessStatus('microphone');
    if (status === 'granted') return true;
    if (status === 'denied' || status === 'restricted') return false;
    return systemPreferences.askForMediaAccess('microphone');
});
