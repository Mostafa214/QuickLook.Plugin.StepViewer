using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Xml.Linq;
using Microsoft.Web.WebView2.Core;

namespace QuickLook.Plugin.StepViewer
{
    /// <summary>
    /// Reusable WPF adapter hosting Microsoft Edge WebView2, coordinating warm pooling,
    /// QuickLook accelerator-key forwarding with hierarchical Escape handshake, token-isolated
    /// file streaming, ProcessFailed crash recovery, guardrail UI, DPI sync, and typed JSON IPC.
    /// </summary>
    public partial class StepViewerControl : UserControl, IDisposable
    {
        public event EventHandler OnModelLoaded;
        public event EventHandler<string> OnModelError;
        public event EventHandler OnReady;
        public event EventHandler<CoreWebView2ProcessFailedKind> OnProcessFailed;

        private const long CadThresholdBytes = 35L * 1024 * 1024; // 35 MB guardrail for STEP/IGES/BREP (WebAssembly)
        private const long StlThresholdBytes = 150L * 1024 * 1024; // 150 MB guardrail for mesh/SolidWorks formats
        private const int MaxRetainedStreamTokens = 32;

        // Win32 Virtual-Key codes for QuickLook navigation forwarding
        internal const uint VkEscape = 0x1B;
        internal const uint VkSpace = 0x20;
        internal const uint VkLeft = 0x25;
        internal const uint VkUp = 0x26;
        internal const uint VkRight = 0x27;
        internal const uint VkDown = 0x28;

        private readonly ConcurrentDictionary<string, string> _streamTokens =
            new ConcurrentDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        private readonly ConcurrentQueue<string> _streamTokenOrder = new ConcurrentQueue<string>();
        private readonly CancellationTokenSource _disposeCts = new CancellationTokenSource();

        private volatile string _activeStreamTokenId;
        private string _currentFilePath;
        private string _guardrailFilePath;
        private StepMetadata _guardrailMetadata;
        private string _pendingFilePath;
        private StepMetadata _pendingMetadata;
        private string _hostTheme = "dark";
        private bool _isInitialized;
        private bool _isViewportReady;
        private bool _hasLoadedModel;
        private volatile bool _hasProcessFailed;
        private volatile bool _isDisposed;
        private bool _isInitializing;
        private volatile bool _isInputFocused;
        private volatile bool _captureSpace;
        private volatile bool _captureArrows;
        private string _assetsDir;
        private CoreWebView2 _attachedCoreWebView2;
        private CoreWebView2Controller _attachedController;

        public static void Log(string msg)
        {
#if DEBUG
            try
            {
                string line = $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff}] {msg}{Environment.NewLine}";
                string logDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"pooi.moe\QuickLook");
                if (!Directory.Exists(logDir)) Directory.CreateDirectory(logDir);
                File.AppendAllText(Path.Combine(logDir, "step_debug.log"), line);
            }
            catch (IOException)
            {
                // Debug log file may be temporarily locked by another process
            }
            catch (UnauthorizedAccessException)
            {
                // Ignore restricted debug log paths
            }
#endif
        }

        public StepViewerControl()
        {
            InitializeComponent();
            SizeChanged += StepViewerControl_SizeChanged;
            if (IsLoaded)
            {
                Dispatcher.BeginInvoke(new Action(InitializeWebViewAsync));
            }
            else
            {
                Loaded += StepViewerControl_Loaded;
            }
        }

        private void StepViewerControl_Loaded(object sender, RoutedEventArgs e)
        {
            Loaded -= StepViewerControl_Loaded;
            InitializeWebViewAsync();
        }

        public bool IsWebViewInitialized => _isInitialized;
        public bool IsViewportReady => _isViewportReady;
        public bool IsDisposed => _isDisposed;
        public bool HasProcessFailed => _hasProcessFailed;
        internal bool IsInputFocused => _isInputFocused;
        internal bool CaptureSpace => _captureSpace;
        internal bool CaptureArrows => _captureArrows;
        internal string ActiveStreamTokenId => _activeStreamTokenId;
        internal ConcurrentDictionary<string, string> StreamTokens => _streamTokens;
        public Microsoft.Web.WebView2.Wpf.WebView2 WebView => WebViewControl;

        /// <summary>
        /// Syncs the QuickLook host theme ("dark" or "light") to the WebView2 viewport.
        /// </summary>
        public void SetHostTheme(string theme)
        {
            _hostTheme = string.Equals(theme, "light", StringComparison.OrdinalIgnoreCase) ? "light" : "dark";
            if (_isViewportReady && !_isDisposed && WebViewControl?.CoreWebView2 != null)
            {
                IpcMessenger.TryPost(WebViewControl.CoreWebView2, SetThemeCommand.Create(_hostTheme));
            }
        }

        /// <summary>
        /// Resolves the authoritative plugin version string (e.g. "v4.0.0") from QuickLook.Plugin.Metadata.config
        /// or assembly metadata for injection into the WebView2 viewport on VIEWPORT_READY.
        /// </summary>
        public static string ResolveAppVersion()
        {
            try
            {
                string[] candidates =
                {
                    Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location) ?? string.Empty, "QuickLook.Plugin.Metadata.config"),
                    Path.Combine(AppDomain.CurrentDomain.BaseDirectory ?? string.Empty, "QuickLook.Plugin.Metadata.config")
                };

                foreach (string configPath in candidates)
                {
                    if (!string.IsNullOrEmpty(configPath) && File.Exists(configPath))
                    {
                        var doc = XDocument.Load(configPath);
                        string versionValue = doc.Root?.Element("Version")?.Value?.Trim();
                        if (!string.IsNullOrEmpty(versionValue))
                        {
                            return versionValue.StartsWith("v", StringComparison.OrdinalIgnoreCase)
                                ? "v" + versionValue.Substring(1)
                                : "v" + versionValue;
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                Log($"ResolveAppVersion metadata read warning: {ex.Message}");
            }

            Version asmVer = Assembly.GetExecutingAssembly().GetName().Version;
            if (asmVer != null)
            {
                return $"v{asmVer.Major}.{asmVer.Minor}.{asmVer.Build}";
            }

            return "v4.0.0";
        }

        /// <summary>
        /// Validates that an inbound MODEL_READY / LOAD_ERROR requestId correlates with the currently
        /// active file load token so stale callbacks from File A never clear context.IsBusy for File B.
        /// Empty/null requestId is allowed only for backward compatibility with legacy callers.
        /// </summary>
        internal static bool IsMatchingRequestId(string messageRequestId, string activeTokenId)
        {
            if (string.IsNullOrEmpty(messageRequestId))
                return true;

            if (string.IsNullOrEmpty(activeTokenId))
                return false;

            return string.Equals(messageRequestId, activeTokenId, StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>
        /// Pure decision helper determining whether a WebView2 accelerator key should be forwarded
        /// to the parent QuickLook WPF window for seamless preview navigation.
        /// Escape is intentionally NOT swallowed here so JS handles hierarchical Esc dismissal first
        /// and posts REQUEST_CLOSE_PREVIEW when nothing remains to dismiss.
        /// </summary>
        internal static bool ShouldForwardAcceleratorKey(
            uint virtualKey,
            CoreWebView2KeyEventKind keyEventKind,
            bool isInputFocused,
            bool alreadyHandled,
            out Key wpfKey)
        {
            return ShouldForwardAcceleratorKey(
                virtualKey,
                keyEventKind,
                isInputFocused,
                captureSpace: false,
                captureArrows: false,
                alreadyHandled,
                ModifierKeys.None,
                out wpfKey);
        }

        internal static bool ShouldForwardAcceleratorKey(
            uint virtualKey,
            CoreWebView2KeyEventKind keyEventKind,
            bool isInputFocused,
            bool alreadyHandled,
            ModifierKeys modifiers,
            out Key wpfKey)
        {
            return ShouldForwardAcceleratorKey(
                virtualKey,
                keyEventKind,
                isInputFocused,
                captureSpace: false,
                captureArrows: false,
                alreadyHandled,
                modifiers,
                out wpfKey);
        }

        internal static bool ShouldForwardAcceleratorKey(
            uint virtualKey,
            CoreWebView2KeyEventKind keyEventKind,
            bool isInputFocused,
            bool captureSpace,
            bool captureArrows,
            bool alreadyHandled,
            ModifierKeys modifiers,
            out Key wpfKey)
        {
            wpfKey = Key.None;

            if (alreadyHandled || isInputFocused || modifiers != ModifierKeys.None)
                return false;

            if (keyEventKind != CoreWebView2KeyEventKind.KeyDown &&
                keyEventKind != CoreWebView2KeyEventKind.SystemKeyDown)
            {
                return false;
            }

            switch (virtualKey)
            {
                case VkSpace:
                    if (captureSpace)
                        return false;
                    wpfKey = Key.Space;
                    return true;
                case VkUp:
                    if (captureArrows)
                        return false;
                    wpfKey = Key.Up;
                    return true;
                case VkDown:
                    if (captureArrows)
                        return false;
                    wpfKey = Key.Down;
                    return true;
                case VkLeft:
                    if (captureArrows)
                        return false;
                    wpfKey = Key.Left;
                    return true;
                case VkRight:
                    if (captureArrows)
                        return false;
                    wpfKey = Key.Right;
                    return true;
                // VkEscape is deliberately handled in JS first (Hierarchical Esc -> REQUEST_CLOSE_PREVIEW)
                case VkEscape:
                default:
                    return false;
            }
        }

        protected override void OnDpiChanged(DpiScale oldDpi, DpiScale newDpi)
        {
            base.OnDpiChanged(oldDpi, newDpi);
            NotifyHostLayoutChanged(newDpi.DpiScaleX);
        }

        private void StepViewerControl_SizeChanged(object sender, SizeChangedEventArgs e)
        {
            double dpiScale = VisualTreeHelper.GetDpi(this).DpiScaleX;
            NotifyHostLayoutChanged(dpiScale);
        }

        private void NotifyHostLayoutChanged(double dpiScale)
        {
            if (_isDisposed || !_isViewportReady || WebViewControl?.CoreWebView2 == null)
                return;

            if (ActualWidth <= 0 || ActualHeight <= 0)
                return;

            IpcMessenger.TryPost(
                WebViewControl.CoreWebView2,
                HostLayoutMessage.Create(ActualWidth, ActualHeight, dpiScale > 0 ? dpiScale : 1.0));
        }

        public async Task<bool> CapturePreviewToFileAsync(string filePath)
        {
            if (_isDisposed || WebViewControl?.CoreWebView2 == null) return false;
            try
            {
                var dir = Path.GetDirectoryName(filePath);
                if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
                using (var fs = File.Create(filePath))
                    await WebViewControl.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, fs);
                return true;
            }
            catch (Exception ex)
            {
                Log($"CapturePreview error: {ex.Message}");
                return false;
            }
        }

        private async void InitializeWebViewAsync()
        {
            if (_isInitializing || _isInitialized || _isDisposed) return;
            _isInitializing = true;

            try
            {
                var env = await WebViewEnvironmentManager.GetSharedEnvironmentAsync();
                if (_isDisposed || WebViewControl == null) return;

                await WebViewControl.EnsureCoreWebView2Async(env);
                if (_isDisposed || WebViewControl?.CoreWebView2 == null) return;

                var core = WebViewControl.CoreWebView2;
                _attachedCoreWebView2 = core;

                WebViewEnvironmentManager.ConfigureWebView(core);
                _assetsDir = WebViewEnvironmentManager.LocateAssetsDirectory();

                core.WebResourceRequested += CoreWebView2_WebResourceRequested;
                core.WebMessageReceived += CoreWebView2_WebMessageReceived;
                core.ProcessFailed += CoreWebView2_ProcessFailed;

                AttachAcceleratorKeyHook();

                if (_isDisposed)
                {
                    UnsubscribeAllEvents();
                    return;
                }

                _isInitialized = true;
                _isInitializing = false;
                _hasProcessFailed = false;
                core.Navigate("https://step-viewer.local/viewer.html");
            }
            catch (Exception ex)
            {
                _isInitializing = false;
                if (_isDisposed) return;

                LoadingOverlay.Visibility = Visibility.Collapsed;
                bool isMissing = ex.GetType().Name.Contains("WebView2") ||
                                 ex is DllNotFoundException ||
                                 ex.Message.IndexOf("WebView2", StringComparison.OrdinalIgnoreCase) >= 0;
                TxtErrorMessage.Text = isMissing
                    ? "Microsoft Edge WebView2 Runtime is required to view 3D CAD files. Please download and install the free Evergreen WebView2 Runtime from Microsoft."
                    : $"Failed to initialize 3D CAD engine:\n{ex.Message}";
                BtnDownloadWebView2.Visibility = isMissing ? Visibility.Visible : Visibility.Collapsed;
                ErrorOverlay.Visibility = Visibility.Visible;
                _ = Dispatcher.BeginInvoke(new Action(() =>
                {
                    if (!_isDisposed)
                    {
                        OnModelError?.Invoke(this, $"Failed to initialize 3D CAD engine: {ex.Message}");
                    }
                }));
            }
        }

        private void CoreWebView2_ProcessFailed(object sender, CoreWebView2ProcessFailedEventArgs e)
        {
            if (_isDisposed)
                return;

            CoreWebView2ProcessFailedKind kind = e?.ProcessFailedKind ?? CoreWebView2ProcessFailedKind.UnknownProcessExited;
            Log($"[WebView2] ProcessFailed: Kind={kind}, Reason={e?.Reason}, ExitCode={e?.ExitCode}");

            if (kind == CoreWebView2ProcessFailedKind.BrowserProcessExited)
            {
                WebViewEnvironmentManager.ResetSharedEnvironment();
            }

            // Reset initialization flags so recovery can recreate a clean control
            _isInitialized = false;
            _isInitializing = false;
            _isViewportReady = false;
            _hasLoadedModel = false;
            _hasProcessFailed = true;

            _ = Dispatcher.BeginInvoke(new Action(() =>
            {
                if (_isDisposed)
                    return;

                LoadingOverlay.Visibility = Visibility.Collapsed;
                TxtErrorMessage.Text = $"The 3D rendering engine process stopped unexpectedly ({kind}). Attempting recovery...";
                BtnDownloadWebView2.Visibility = Visibility.Collapsed;
                ErrorOverlay.Visibility = Visibility.Visible;

                OnProcessFailed?.Invoke(this, kind);
            }));
        }

        private void AttachAcceleratorKeyHook()
        {
            if (_attachedController != null || WebViewControl == null)
                return;

            var controller = TryResolveCoreWebView2Controller(WebViewControl);
            if (controller != null)
            {
                _attachedController = controller;
                _attachedController.AcceleratorKeyPressed += CoreWebView2Controller_AcceleratorKeyPressed;
            }
            else
            {
                Log("[Warning] Could not resolve CoreWebView2Controller via reflection; QuickLook Space/Arrow key forwarding is inactive for this WebView2 runtime.");
            }
        }

        private static CoreWebView2Controller TryResolveCoreWebView2Controller(Microsoft.Web.WebView2.Wpf.WebView2 webView)
        {
            if (webView == null)
                return null;

            try
            {
                const BindingFlags flags = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;

                // Direct property check if exposed by runtime version
                var directProp = webView.GetType().GetProperty("CoreWebView2Controller", flags);
                if (directProp?.GetValue(webView) is CoreWebView2Controller directController)
                    return directController;

                // Microsoft.Web.WebView2.Wpf.WebView2 wraps CoreWebView2Controller inside m_webview2Base
                var baseField = webView.GetType().GetField("m_webview2Base", flags);
                if (baseField == null)
                {
                    Log("[Warning] Reflection lookup failed: field 'm_webview2Base' not found on WebView2 control.");
                    return null;
                }

                object webViewBase = baseField.GetValue(webView);
                if (webViewBase == null)
                {
                    Log("[Warning] Reflection lookup failed: 'm_webview2Base' value was null.");
                    return null;
                }

                var ctrlProp = webViewBase.GetType().GetProperty("CoreWebView2Controller", flags);
                if (ctrlProp == null)
                {
                    Log("[Warning] Reflection lookup failed: property 'CoreWebView2Controller' not found on m_webview2Base.");
                    return null;
                }

                if (ctrlProp.GetValue(webViewBase) is CoreWebView2Controller controller)
                    return controller;

                Log("[Warning] Reflection lookup failed: CoreWebView2Controller property returned null.");
            }
            catch (Exception ex)
            {
                Log($"Failed to attach CoreWebView2Controller accelerator hook: {ex.Message}");
            }

            return null;
        }

        private void CoreWebView2Controller_AcceleratorKeyPressed(object sender, CoreWebView2AcceleratorKeyPressedEventArgs e)
        {
            if (_isDisposed || e == null)
                return;

            if (!ShouldForwardAcceleratorKey(
                e.VirtualKey,
                e.KeyEventKind,
                _isInputFocused,
                _captureSpace,
                _captureArrows,
                e.Handled,
                Keyboard.Modifiers,
                out Key wpfKey))
            {
                return;
            }

            e.Handled = true;
            _ = Dispatcher.BeginInvoke(new Action(() => ForwardKeyToParentQuickLookWindow(wpfKey)));
        }

        private void ForwardKeyToParentQuickLookWindow(Key key)
        {
            if (_isDisposed)
                return;

            try
            {
                Window parentWindow = Window.GetWindow(this);
                if (parentWindow == null)
                    return;

                PresentationSource source = PresentationSource.FromVisual(parentWindow);
                if (source == null)
                    return;

                var previewArgs = new KeyEventArgs(Keyboard.PrimaryDevice, source, 0, key)
                {
                    RoutedEvent = Keyboard.PreviewKeyDownEvent
                };
                parentWindow.RaiseEvent(previewArgs);

                if (!previewArgs.Handled)
                {
                    var keyDownArgs = new KeyEventArgs(Keyboard.PrimaryDevice, source, 0, key)
                    {
                        RoutedEvent = Keyboard.KeyDownEvent
                    };
                    parentWindow.RaiseEvent(keyDownArgs);
                }
            }
            catch (Exception ex)
            {
                Log($"Failed to forward accelerator key {key} to QuickLook window: {ex.Message}");
            }
        }

        private void CoreWebView2_WebResourceRequested(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            if (_isDisposed)
                return;

            var core = _attachedCoreWebView2 ?? WebViewControl?.CoreWebView2;
            WebViewEnvironmentManager.HandleWebResourceRequested(core, e, _assetsDir, _streamTokens, _activeStreamTokenId);
        }

        private void FocusWebViewIfVisible()
        {
            _ = Dispatcher.BeginInvoke(new Action(() =>
            {
                if (!_isDisposed && WebViewControl != null && WebViewControl.IsVisible)
                {
                    WebViewControl.Focus();
                    Keyboard.Focus(WebViewControl);
                }
            }));
        }

        private void CoreWebView2_WebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (_isDisposed)
                return;

            try
            {
                string json = e.WebMessageAsJson;
                if (string.IsNullOrEmpty(json)) return;

                var msg = IpcMessageParser.Parse(json);
                if (msg == null) return;

                switch (msg)
                {
                    case ViewportReadyMessage readyMsg:
                        _isViewportReady = true;
                        IpcMessenger.TryPost(
                            WebViewControl?.CoreWebView2,
                            AppVersionMessage.Create(ResolveAppVersion(), readyMsg.RequestId));
                        IpcMessenger.TryPost(
                            WebViewControl?.CoreWebView2,
                            SetThemeCommand.Create(_hostTheme, readyMsg.RequestId));
                        NotifyHostLayoutChanged(VisualTreeHelper.GetDpi(this).DpiScaleX);
                        FocusWebViewIfVisible();
                        OnReady?.Invoke(this, EventArgs.Empty);

                        if (!string.IsNullOrEmpty(_pendingFilePath))
                        {
                            string path = _pendingFilePath;
                            StepMetadata meta = _pendingMetadata;
                            _pendingFilePath = null;
                            _pendingMetadata = null;
                            StartLoading(path, meta, sendResetFirst: false);
                        }
                        break;

                    case ModelLoadedMessage loadedMsg:
                        if (!IsMatchingRequestId(loadedMsg.RequestId, _activeStreamTokenId))
                        {
                            Log($"[IPC] Ignored stale MODEL_READY (requestId={loadedMsg.RequestId}, active={_activeStreamTokenId}).");
                            break;
                        }
                        LoadingOverlay.Visibility = Visibility.Collapsed;
                        ErrorOverlay.Visibility = Visibility.Collapsed;
                        _hasLoadedModel = true;
                        FocusWebViewIfVisible();
                        OnModelLoaded?.Invoke(this, EventArgs.Empty);
                        break;

                    case ModelErrorMessage errMsg:
                        if (!IsMatchingRequestId(errMsg.RequestId, _activeStreamTokenId))
                        {
                            Log($"[IPC] Ignored stale LOAD_ERROR (requestId={errMsg.RequestId}, active={_activeStreamTokenId}).");
                            break;
                        }
                        LoadingOverlay.Visibility = Visibility.Collapsed;
                        string message = !string.IsNullOrEmpty(errMsg.Message) ? errMsg.Message : "Unknown CAD rendering error";
                        TxtErrorMessage.Text = message;
                        BtnDownloadWebView2.Visibility = Visibility.Collapsed;
                        ErrorOverlay.Visibility = Visibility.Visible;
                        OnModelError?.Invoke(this, message);
                        break;

                    case InputFocusStateMessage focusMsg:
                        _isInputFocused = focusMsg.IsFocused;
                        _captureSpace = focusMsg.CaptureSpace;
                        _captureArrows = focusMsg.CaptureArrows;
                        break;

                    case RequestClosePreviewMessage _:
                        _ = Dispatcher.BeginInvoke(new Action(() => ForwardKeyToParentQuickLookWindow(Key.Escape)));
                        break;

                    case SaveFileMessage saveFileMsg:
                        DispatchHostExportTask(
                            (owner, core) => SnapshotExportService.HandleSaveFileAsync(owner, core, saveFileMsg),
                            "Save file",
                            saveFileMsg.RequestId);
                        break;

                    case CopyTextMessage copyTextMsg:
                        DispatchHostExportTask(
                            (_, core) => SnapshotExportService.HandleCopyTextAsync(copyTextMsg, core),
                            "Copy text",
                            copyTextMsg.RequestId);
                        break;

                    case SaveSnapshotMessage snap:
                        DispatchHostExportTask(
                            (owner, core) => SnapshotExportService.HandleSaveSnapshotAsync(owner, core, snap),
                            "Save snapshot",
                            snap.RequestId);
                        break;

                    case CopySnapshotMessage copySnap:
                        DispatchHostExportTask(
                            (_, core) => SnapshotExportService.HandleCopySnapshotAsync(copySnap, core),
                            "Copy snapshot",
                            copySnap.RequestId);
                        break;

                    case ExportModelMessage exportMsg:
                        DispatchHostExportTask(
                            (owner, core) => SnapshotExportService.HandleExportModelAsync(owner, core, exportMsg),
                            "Export 3D model",
                            exportMsg.RequestId);
                        break;

                    case OpenSavedFolderMessage openSavedMsg:
                        HandleShellIntegrationCommand(
                            () => TryBuildOpenSavedFolderStartInfo(SnapshotExportService.LastSavedExportPath, out ProcessStartInfo psi, out string err)
                                ? (psi, null)
                                : (null, err),
                            "Show in Explorer",
                            openSavedMsg.RequestId);
                        break;

                    case RevealCurrentFileMessage revealMsg:
                        HandleShellIntegrationCommand(
                            () => TryBuildRevealCurrentFileStartInfo(_currentFilePath, out ProcessStartInfo psi, out string err)
                                ? (psi, null)
                                : (null, err),
                            "Reveal in Explorer",
                            revealMsg.RequestId);
                        break;

                    case OpenInDefaultAppMessage openAppMsg:
                        HandleShellIntegrationCommand(
                            () => TryBuildOpenInDefaultAppStartInfo(_currentFilePath, out ProcessStartInfo psi, out string err)
                                ? (psi, null)
                                : (null, err),
                            "Open in CAD app",
                            openAppMsg.RequestId);
                        break;

                    case StartUpdateDownloadMessage updateMsg:
                        _ = PluginUpdateService.Instance.ExecuteAutoUpdateDownloadAsync(
                            updateMsg.DownloadUrl,
                            updateMsg.Version,
                            () => WebViewControl?.CoreWebView2,
                            () => _isDisposed,
                            action => Dispatcher.BeginInvoke(action),
                            updateMsg.RequestId,
                            _disposeCts.Token);
                        break;

                    case ApplyUpdateRestartMessage restartMsg:
                        PluginUpdateService.Instance.ApplyUpdateAndRestart(
                            () => WebViewControl?.CoreWebView2,
                            () => _isDisposed,
                            action => Dispatcher.BeginInvoke(action),
                            restartMsg.RequestId);
                        break;
                }
            }
            catch (Exception ex)
            {
                Log($"Error handling web message: {ex}");
                OnModelError?.Invoke(this, $"Error handling web message: {ex.Message}");
            }
        }

        private void DispatchHostExportTask(
            Func<Window, CoreWebView2, Task<bool>> handler,
            string operationLabel,
            string requestId = null)
        {
            _ = Dispatcher.BeginInvoke(new Action(async () =>
            {
                if (_isDisposed)
                    return;

                var core = _attachedCoreWebView2 ?? WebViewControl?.CoreWebView2;
                try
                {
                    Window owner = Window.GetWindow(this);
                    await handler(owner, core);
                }
                catch (Exception ex)
                {
                    Log($"{operationLabel} failed: {ex}");
                    IpcMessenger.TryPost(core, HostToastMessage.Create($"{operationLabel} failed: {ex.Message}", "error", requestId));
                }
            }));
        }

        /// <summary>
        /// Registers a file path under an immutable GUID request token so concurrent or rapid
        /// file switches always stream the exact intended file.
        /// </summary>
        internal string RegisterStreamToken(string filePath)
        {
            string tokenId = Guid.NewGuid().ToString("N");
            _streamTokens[tokenId] = filePath;
            _activeStreamTokenId = tokenId;
            _streamTokenOrder.Enqueue(tokenId);

            while (_streamTokens.Count > MaxRetainedStreamTokens && _streamTokenOrder.TryDequeue(out string oldest))
            {
                if (!string.Equals(oldest, _activeStreamTokenId, StringComparison.OrdinalIgnoreCase))
                {
                    _streamTokens.TryRemove(oldest, out _);
                }
            }

            return tokenId;
        }

        public void LoadStepFile(string filePath)
        {
            LoadFile(filePath, null);
        }

        /// <summary>
        /// Loads a CAD or 3D mesh file into the warm WebView2 viewport. When reusing a pooled instance,
        /// sends RESET_SCENE before dispatching LOAD_URL with a fresh request-token stream URL.
        /// Retries InitializeWebViewAsync if a transient startup failure previously occurred.
        /// </summary>
        public void LoadFile(string filePath, StepMetadata metadata)
        {
            if (_isDisposed)
                return;

            if (string.IsNullOrEmpty(filePath) || !File.Exists(filePath))
            {
                LoadingOverlay.Visibility = Visibility.Collapsed;
                GuardrailOverlay.Visibility = Visibility.Collapsed;
                TxtErrorMessage.Text = "Specified CAD file does not exist.";
                BtnDownloadWebView2.Visibility = Visibility.Collapsed;
                ErrorOverlay.Visibility = Visibility.Visible;
                OnModelError?.Invoke(this, "Specified CAD file does not exist.");
                return;
            }

            // Allow retry if a transient startup error left WebView2 uninitialized after Loaded fired
            if (!_isInitialized && !_isInitializing && !_hasProcessFailed)
            {
                InitializeWebViewAsync();
            }

            ResetInputFocusState();
            ErrorOverlay.Visibility = Visibility.Collapsed;
            _currentFilePath = filePath;
            _guardrailFilePath = filePath;
            _guardrailMetadata = metadata;

            var fi = new FileInfo(filePath);
            string ext = Path.GetExtension(filePath)?.ToLowerInvariant() ?? string.Empty;
            bool isMeshFormat = ext == ".stl" || ext == ".3mf" || ext == ".obj" || ext == ".ply" || ext == ".glb" || ext == ".gltf" || ext == ".sldprt" || ext == ".sldasm";
            long threshold = isMeshFormat ? StlThresholdBytes : CadThresholdBytes;

            if (fi.Length > threshold)
            {
                if (_isViewportReady && _hasLoadedModel)
                {
                    IpcMessenger.TryPost(WebViewControl?.CoreWebView2, ResetSceneCommand.Create("guardrail"));
                    _hasLoadedModel = false;
                }
                ShowGuardrail(filePath, fi.Length, metadata);
            }
            else
            {
                GuardrailOverlay.Visibility = Visibility.Collapsed;
                StartLoading(filePath, metadata, sendResetFirst: _hasLoadedModel);
            }
        }

        /// <summary>
        /// Resets transient preview state and prunes stream tokens when returning the warm
        /// WebView2 control to the plugin pool.
        /// </summary>
        public void ResetForPool()
        {
            if (_isDisposed)
                return;

            _pendingFilePath = null;
            _pendingMetadata = null;
            _currentFilePath = null;
            _guardrailFilePath = null;
            _guardrailMetadata = null;
            ResetInputFocusState();
            _activeStreamTokenId = null;
            _streamTokens.Clear();
            while (_streamTokenOrder.TryDequeue(out _))
            {
                // Drain queue cleanly
            }

            GuardrailPreviewWrap.Visibility = Visibility.Collapsed;
            ImgGuardrailPreview.Source = null;
            GuardrailOverlay.Visibility = Visibility.Collapsed;
            ErrorOverlay.Visibility = Visibility.Collapsed;
            LoadingOverlay.Visibility = Visibility.Collapsed;

            CancelCurrentOperation();

            if (_isViewportReady && WebViewControl?.CoreWebView2 != null)
            {
                IpcMessenger.TryPost(WebViewControl.CoreWebView2, ResetSceneCommand.Create("pool_cleanup"));
                _hasLoadedModel = false;
            }
        }

        private void ShowGuardrail(string filePath, long sizeBytes, StepMetadata preParsedMetadata)
        {
            var meta = preParsedMetadata ?? StepMetadataParser.ExtractMetadata(filePath);
            string ext = Path.GetExtension(filePath)?.ToLowerInvariant() ?? string.Empty;
            if (ext == ".stl" || ext == ".3mf" || ext == ".obj" || ext == ".ply" || ext == ".glb" || ext == ".gltf" || ext == ".sldprt" || ext == ".sldasm")
            {
                string meshLabel = ext.TrimStart('.').ToUpperInvariant();
                TxtGuardrailNotice.Text = $"This {meshLabel} mesh is larger than 150 MB. Parsing and rendering large triangle meshes may require high memory and take several seconds to compute.";
            }
            else
            {
                string formatLabel = "STEP";
                if (ext == ".iges" || ext == ".igs") formatLabel = "IGES";
                else if (ext == ".brep") formatLabel = "BREP";
                TxtGuardrailNotice.Text = $"This {formatLabel} file is larger than 35 MB. Tessellating large assemblies in WebAssembly may require high memory and take several seconds to compute.";
            }

            TxtMetaFileName.Text = Path.GetFileName(filePath);
            TxtMetaFileSize.Text = $"{sizeBytes / (1024.0 * 1024.0):F1} MB ({sizeBytes:N0} bytes)";
            TxtMetaSchema.Text = string.IsNullOrEmpty(meta.Schema) ? "Unknown Schema" : meta.Schema;
            TxtMetaSoftware.Text = string.IsNullOrEmpty(meta.OriginatingSystem) ? "Unknown Authoring System" : meta.OriginatingSystem;

            GuardrailPreviewWrap.Visibility = Visibility.Collapsed;
            ImgGuardrailPreview.Source = null;
            if (ext == ".sldprt" || ext == ".sldasm")
            {
                LoadSolidWorksGuardrailPreviewAsync(filePath);
            }

            GuardrailOverlay.Visibility = Visibility.Visible;
            LoadingOverlay.Visibility = Visibility.Collapsed;
            OnModelLoaded?.Invoke(this, EventArgs.Empty);
        }

        private void LoadSolidWorksGuardrailPreviewAsync(string targetFilePath)
        {
            var token = _disposeCts.Token;
            _ = Task.Run(() =>
            {
                if (token.IsCancellationRequested)
                    return null;

                return StepMetadataParser.TryExtractSolidWorksPreviewPng(targetFilePath, out byte[] pngBytes)
                    ? pngBytes
                    : null;
            }, token).ContinueWith(t =>
            {
                if (t.IsCanceled || t.IsFaulted || _isDisposed)
                    return;

                byte[] pngBytes = t.Result;
                if (pngBytes == null || pngBytes.Length == 0)
                    return;

                _ = Dispatcher.BeginInvoke(new Action(() =>
                {
                    if (_isDisposed ||
                        GuardrailOverlay.Visibility != Visibility.Visible ||
                        !string.Equals(_guardrailFilePath, targetFilePath, StringComparison.OrdinalIgnoreCase))
                    {
                        return;
                    }

                    try
                    {
                        using (var ms = new MemoryStream(pngBytes))
                        {
                            var bmp = new BitmapImage();
                            bmp.BeginInit();
                            bmp.CacheOption = BitmapCacheOption.OnLoad;
                            bmp.CreateOptions = BitmapCreateOptions.PreservePixelFormat;
                            bmp.StreamSource = ms;
                            bmp.EndInit();
                            bmp.Freeze();

                            ImgGuardrailPreview.Source = bmp;
                            GuardrailPreviewWrap.Visibility = Visibility.Visible;
                        }
                    }
                    catch (Exception ex)
                    {
                        Log($"SolidWorks Guardrail PreviewPNG decode skipped: {ex.Message}");
                        GuardrailPreviewWrap.Visibility = Visibility.Collapsed;
                        ImgGuardrailPreview.Source = null;
                    }
                }));
            }, TaskScheduler.Default);
        }

        private void BtnRenderLargeModel_Click(object sender, RoutedEventArgs e)
        {
            GuardrailPreviewWrap.Visibility = Visibility.Collapsed;
            ImgGuardrailPreview.Source = null;
            GuardrailOverlay.Visibility = Visibility.Collapsed;
            if (!string.IsNullOrEmpty(_guardrailFilePath))
            {
                TxtLoadingStatus.Text = $"Tessellating {Path.GetFileName(_guardrailFilePath)}...";
                LoadingOverlay.Visibility = Visibility.Visible;
                StartLoading(_guardrailFilePath, _guardrailMetadata, sendResetFirst: _hasLoadedModel);
            }
        }

        private void ResetInputFocusState()
        {
            _isInputFocused = false;
            _captureSpace = false;
            _captureArrows = false;
        }

        private static bool IsStepOrIgesExtension(string filePath)
        {
            string ext = Path.GetExtension(filePath);
            if (string.IsNullOrEmpty(ext))
                return false;

            return string.Equals(ext, ".step", StringComparison.OrdinalIgnoreCase) ||
                   string.Equals(ext, ".stp", StringComparison.OrdinalIgnoreCase) ||
                   string.Equals(ext, ".p21", StringComparison.OrdinalIgnoreCase) ||
                   string.Equals(ext, ".iges", StringComparison.OrdinalIgnoreCase) ||
                   string.Equals(ext, ".igs", StringComparison.OrdinalIgnoreCase);
        }

        private void StartLoading(string filePath, StepMetadata metadata, bool sendResetFirst)
        {
            if (_isDisposed)
                return;

            if (!_isViewportReady || WebViewControl?.CoreWebView2 == null)
            {
                _pendingFilePath = filePath;
                _pendingMetadata = metadata;
                return;
            }

            ResetInputFocusState();

            string tokenId = RegisterStreamToken(filePath);
            string streamUrl = $"{WebViewEnvironmentManager.StreamOrigin}/cad-file?id={tokenId}";

            if (sendResetFirst)
            {
                IpcMessenger.TryPost(WebViewControl.CoreWebView2, ResetSceneCommand.Create("file_switch", tokenId));
            }

            StepMetadata resolvedMetadata = metadata;
            if (resolvedMetadata == null && IsStepOrIgesExtension(filePath))
            {
                resolvedMetadata = StepMetadataParser.ExtractMetadata(filePath);
            }

            var cmd = LoadModelCommand.Create(streamUrl, Path.GetFileName(filePath), tokenId, resolvedMetadata, tokenId);
            IpcMessenger.TryPost(WebViewControl.CoreWebView2, cmd);
        }

        public void CancelCurrentOperation()
        {
            try
            {
                if (!_isDisposed && _isInitialized && WebViewControl?.CoreWebView2 != null)
                {
                    IpcMessenger.TryPost(WebViewControl.CoreWebView2, ViewportActionCommand.Cancel);
                }
            }
            catch (Exception ex)
            {
                Log($"CancelCurrentOperation error: {ex.Message}");
            }
        }

        private void UnsubscribeAllEvents()
        {
            Loaded -= StepViewerControl_Loaded;
            SizeChanged -= StepViewerControl_SizeChanged;

            if (_attachedController != null)
            {
                try
                {
                    _attachedController.AcceleratorKeyPressed -= CoreWebView2Controller_AcceleratorKeyPressed;
                }
                catch (Exception ex)
                {
                    Log($"AcceleratorKeyPressed unsubscribe warning: {ex.Message}");
                }
                _attachedController = null;
            }

            var core = _attachedCoreWebView2 ?? WebViewControl?.CoreWebView2;
            if (core != null)
            {
                try
                {
                    core.WebResourceRequested -= CoreWebView2_WebResourceRequested;
                    core.WebMessageReceived -= CoreWebView2_WebMessageReceived;
                    core.ProcessFailed -= CoreWebView2_ProcessFailed;
                    WebViewEnvironmentManager.UnconfigureWebView(core);
                }
                catch (Exception ex)
                {
                    Log($"CoreWebView2 event unsubscribe warning: {ex.Message}");
                }
            }
            _attachedCoreWebView2 = null;
        }

        private void HandleShellIntegrationCommand(
            Func<(ProcessStartInfo StartInfo, string Error)> buildStartInfo,
            string operationLabel,
            string requestId)
        {
            _ = Dispatcher.BeginInvoke(new Action(() =>
            {
                if (_isDisposed)
                    return;

                var core = _attachedCoreWebView2 ?? WebViewControl?.CoreWebView2;
                try
                {
                    var (psi, err) = buildStartInfo();
                    if (psi == null)
                    {
                        Log($"[Security] {operationLabel} rejected: {err}");
                        IpcMessenger.TryPost(core, HostToastMessage.Create(err ?? $"{operationLabel} unavailable.", "error", requestId));
                        return;
                    }

                    Process.Start(psi);
                }
                catch (Exception ex)
                {
                    Log($"{operationLabel} failed: {ex.Message}");
                    IpcMessenger.TryPost(core, HostToastMessage.Create($"{operationLabel} failed: {ex.Message}", "error", requestId));
                }
            }));
        }

        internal static bool TryBuildOpenSavedFolderStartInfo(
            string hostRecordedSavedPath,
            out ProcessStartInfo startInfo,
            out string error)
        {
            return TryBuildExplorerSelectStartInfo(
                hostRecordedSavedPath,
                path => SnapshotExportService.AllowedSaveFileExtensions.Contains(Path.GetExtension(path) ?? string.Empty),
                out startInfo,
                out error);
        }

        internal static bool TryBuildRevealCurrentFileStartInfo(
            string hostRecordedCurrentPath,
            out ProcessStartInfo startInfo,
            out string error)
        {
            return TryBuildExplorerSelectStartInfo(
                hostRecordedCurrentPath,
                Plugin.IsSupportedExtension,
                out startInfo,
                out error);
        }

        internal static bool TryBuildExplorerSelectStartInfo(
            string candidatePath,
            Func<string, bool> isAllowedExtension,
            out ProcessStartInfo startInfo,
            out string error)
        {
            startInfo = null;
            if (!TryValidateHostExecutablePath(candidatePath, isAllowedExtension, out string safeFullPath, out error))
                return false;

            startInfo = new ProcessStartInfo
            {
                FileName = "explorer.exe",
                Arguments = $"/select,\"{safeFullPath}\"",
                UseShellExecute = true
            };
            return true;
        }

        internal static bool TryBuildOpenInDefaultAppStartInfo(
            string hostRecordedCurrentPath,
            out ProcessStartInfo startInfo,
            out string error)
        {
            startInfo = null;
            if (!TryValidateHostExecutablePath(hostRecordedCurrentPath, Plugin.IsSupportedExtension, out string safeFullPath, out error))
                return false;

            startInfo = new ProcessStartInfo
            {
                FileName = safeFullPath,
                UseShellExecute = true
            };
            return true;
        }

        private static bool TryValidateHostExecutablePath(
            string candidatePath,
            Func<string, bool> isAllowedExtension,
            out string safeFullPath,
            out string error)
        {
            safeFullPath = null;
            error = null;

            if (string.IsNullOrWhiteSpace(candidatePath))
            {
                error = "No target file is available for this action.";
                return false;
            }

            string trimmed = candidatePath.Trim();
            if (trimmed.IndexOf('"') >= 0 || trimmed.IndexOf('\0') >= 0 ||
                trimmed.IndexOf('\r') >= 0 || trimmed.IndexOf('\n') >= 0)
            {
                error = "Rejected unsafe characters in file path.";
                return false;
            }

            if (trimmed.Contains(".."))
            {
                error = "Path traversal segments are rejected.";
                return false;
            }

            if (Uri.TryCreate(trimmed, UriKind.Absolute, out Uri parsedUri) && !parsedUri.IsFile)
            {
                error = "Non-file URIs are rejected.";
                return false;
            }

            if (!Path.IsPathRooted(trimmed))
            {
                error = "Relative paths are rejected.";
                return false;
            }

            string fullPath;
            try
            {
                fullPath = Path.GetFullPath(trimmed);
            }
            catch (Exception)
            {
                error = "Invalid file path format.";
                return false;
            }

            string ext = Path.GetExtension(fullPath);
            if (string.IsNullOrEmpty(ext) || SnapshotExportService.DangerousFileExtensions.Contains(ext))
            {
                error = "Executable or dangerous file type rejected.";
                return false;
            }

            if (isAllowedExtension != null && !isAllowedExtension(fullPath))
            {
                error = $"File extension '{ext}' is not allowlisted for this action.";
                return false;
            }

            string fileName = Path.GetFileName(fullPath);
            if (string.IsNullOrWhiteSpace(fileName) || SnapshotExportService.IsDosDeviceName(fileName))
            {
                error = "Reserved Windows device name rejected.";
                return false;
            }

            if (!File.Exists(fullPath))
            {
                error = "Target file no longer exists on disk.";
                return false;
            }

            safeFullPath = fullPath;
            return true;
        }

        public void Dispose()
        {
            if (_isDisposed) return;
            _isDisposed = true;
            _currentFilePath = null;

            try
            {
                _disposeCts.Cancel();
                _disposeCts.Dispose();
            }
            catch (ObjectDisposedException)
            {
                // Already disposed
            }

            try
            {
                var core = _attachedCoreWebView2 ?? WebViewControl?.CoreWebView2;
                if (_isInitialized && core != null)
                {
                    IpcMessenger.TryPost(core, ViewportActionCommand.Dispose);
                    IpcMessenger.TryPost(core, ViewportActionCommand.Cancel);
                }

                UnsubscribeAllEvents();
                _streamTokens.Clear();
                while (_streamTokenOrder.TryDequeue(out _))
                {
                    // Drain queue cleanly
                }

                if (WebViewControl != null)
                {
                    if (WebViewControl.CoreWebView2 != null)
                    {
                        WebViewControl.CoreWebView2.Stop();
                        WebViewControl.CoreWebView2.Navigate("about:blank");
                    }
                    WebViewControl.Dispose();
                }
            }
            catch (Exception ex)
            {
                Log($"Dispose error: {ex.Message}");
            }
        }

        private void BtnDownloadWebView2_Click(object sender, RoutedEventArgs e)
        {
            try
            {
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo
                {
                    FileName = "https://go.microsoft.com/fwlink/p/?LinkId=2124703",
                    UseShellExecute = true
                });
            }
            catch (Exception ex)
            {
                Log($"Failed to launch browser: {ex.Message}");
            }
        }

        #region Backward Compatibility Static Forwarders (For Tests & External Callers)
        public static string ComputeFileSha256(string filePath) => PluginUpdateService.ComputeFileSha256(filePath);
        public static bool FixedTimeEquals(string hashA, string hashB) => PluginUpdateService.FixedTimeEquals(hashA, hashB);
        internal static bool IsTrustedGitHubUpdateUrl(string url, out Uri validatedUri) => PluginUpdateService.IsTrustedGitHubUpdateUrl(url, out validatedUri);
        internal static void ValidateZipArchiveEntries(string zipFilePath) => PluginUpdateService.ValidateZipArchiveEntries(zipFilePath);
        public static bool IsValidSnapshotTargetPath(string path) => SnapshotExportService.IsValidSnapshotTargetPath(path);
        public static bool TryValidateSnapshotTargetPath(string rawPath, out string validatedPath) => SnapshotExportService.TryValidateSnapshotTargetPath(rawPath, out validatedPath);
        public static bool IsValidImageHeader(byte[] bytes) => SnapshotExportService.IsValidImageHeader(bytes);
        #endregion
    }
}
