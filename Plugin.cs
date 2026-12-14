using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using QuickLook.Common.Plugin;

namespace QuickLook.Plugin.StepViewer
{
    public class Plugin : IViewer
    {
        internal static readonly string[] SupportedExtensions =
        {
            ".step", ".stp", ".p21", ".iges", ".igs", ".brep",
            ".sldprt", ".sldasm",
            ".stl", ".3mf", ".obj", ".ply", ".glb", ".gltf"
        };

        internal static bool IsSupportedExtension(string pathOrExtension)
        {
            if (string.IsNullOrWhiteSpace(pathOrExtension))
                return false;

            string trimmed = pathOrExtension.Trim();
            string ext = trimmed.StartsWith(".", StringComparison.Ordinal) && trimmed.IndexOfAny(new[] { '/', '\\' }) < 0
                ? trimmed
                : Path.GetExtension(trimmed);

            if (string.IsNullOrEmpty(ext))
                return false;

            foreach (var supported in SupportedExtensions)
            {
                if (string.Equals(ext, supported, StringComparison.OrdinalIgnoreCase))
                    return true;
            }

            return false;
        }

        private static readonly object s_shutdownHookLock = new object();
        private static bool s_shutdownHookRegistered;
        private static StepViewerControl s_pooledViewer;
        private static long s_activeOwnerToken;

        private ContextObject _activeContext;
        private EventHandler _activeLoadedHandler;
        private EventHandler<string> _activeErrorHandler;
        private EventHandler<CoreWebView2ProcessFailedKind> _activeProcessFailedHandler;
        private DispatcherTimer _watchdog;
        private long _ownedToken;
        private string _activePath;
        private StepMetadata _activeMetadata;
        private int _crashRecoveryAttempts;

        /// <summary>
        /// Higher priority than default viewers (0) so CAD and 3D mesh files are exclusively routed here.
        /// </summary>
        public int Priority => 15;

        internal static long ActiveOwnerToken => Volatile.Read(ref s_activeOwnerToken);

        public void Init()
        {
            RegisterShutdownCleanupHook();
            _ = PreWarmWebViewEnvironmentAsync();
        }

        private static async Task PreWarmWebViewEnvironmentAsync()
        {
            try
            {
                await WebViewEnvironmentManager.GetSharedEnvironmentAsync().ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"WebView2 environment pre-warm warning: {ex.Message}");
            }
        }

        private static void RegisterShutdownCleanupHook()
        {
            lock (s_shutdownHookLock)
            {
                if (s_shutdownHookRegistered)
                    return;

                s_shutdownHookRegistered = true;
                AppDomain.CurrentDomain.ProcessExit += OnProcessExit;
                if (Application.Current != null)
                {
                    Application.Current.Exit += OnApplicationExit;
                }
            }
        }

        private static void OnApplicationExit(object sender, ExitEventArgs e)
        {
            DisposePooledViewer();
        }

        private static void OnProcessExit(object sender, EventArgs e)
        {
            DisposePooledViewer();
        }

        /// <summary>
        /// Permanently disposes the pooled warm StepViewerControl instance on plugin/application shutdown.
        /// </summary>
        public static void DisposePooledViewer()
        {
            var viewer = s_pooledViewer;
            s_pooledViewer = null;
            if (viewer == null)
                return;

            try
            {
                if (viewer.Dispatcher != null && !viewer.Dispatcher.HasShutdownStarted && !viewer.Dispatcher.CheckAccess())
                {
                    viewer.Dispatcher.Invoke(new Action(() =>
                    {
                        DetachFromParent(viewer);
                        viewer.Dispose();
                    }));
                }
                else
                {
                    DetachFromParent(viewer);
                    viewer.Dispose();
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Pooled viewer shutdown dispose error: {ex.Message}");
            }
        }

        public bool CanHandle(string path)
        {
            if (string.IsNullOrEmpty(path) || Directory.Exists(path))
                return false;

            string ext = Path.GetExtension(path);
            if (string.IsNullOrEmpty(ext))
                return false;

            bool extMatches = false;
            foreach (var supported in SupportedExtensions)
            {
                if (string.Equals(ext, supported, StringComparison.OrdinalIgnoreCase))
                {
                    extMatches = true;
                    break;
                }
            }

            if (!extMatches)
                return false;

            // Instant extension-first validation of CAD & 3D mesh headers (< 2ms, 1 file open)
            return StepMetadataParser.IsValidCadFile(path);
        }

        public void Prepare(string path, ContextObject context)
        {
            // Set ideal 4:3 CAD view aspect ratio fitted to user display bounds
            context.SetPreferredSizeFit(new Size(1024, 768), 0.85);
        }

        public void View(string path, ContextObject context)
        {
            RegisterShutdownCleanupHook();
            DetachActiveHandlers();
            StopWatchdog();

            _ownedToken = Interlocked.Increment(ref s_activeOwnerToken);
            _activeContext = context;
            _activePath = path;
            _crashRecoveryAttempts = 0;
            context.IsBusy = true;

            var metadata = StepMetadataParser.ExtractMetadata(path);
            _activeMetadata = metadata;
            context.Title = metadata.GetFormattedTitle(Path.GetFileName(path));

            AttachAndLoadViewer(path, metadata, context);
        }

        private void AttachAndLoadViewer(string path, StepMetadata metadata, ContextObject context)
        {
            StepViewerControl viewer = AcquirePooledViewer();
            DetachFromParent(viewer);

            string hostTheme = string.Equals(context?.Theme.ToString(), "Light", StringComparison.OrdinalIgnoreCase)
                ? "light"
                : "dark";
            viewer.SetHostTheme(hostTheme);

            // Keep context.IsBusy = true until MODEL_READY (OnModelLoaded) or LOAD_ERROR (OnModelError) — NOT VIEWPORT_READY
            _activeLoadedHandler = (s, e) =>
            {
                StopWatchdog();
                if (ReferenceEquals(_activeContext, context))
                {
                    context.IsBusy = false;
                }
            };

            _activeErrorHandler = (s, err) =>
            {
                StopWatchdog();
                if (ReferenceEquals(_activeContext, context))
                {
                    context.IsBusy = false;
                }
            };

            _activeProcessFailedHandler = (s, kind) =>
            {
                if (!ReferenceEquals(_activeContext, context) || Volatile.Read(ref s_activeOwnerToken) != _ownedToken)
                    return;

                StepViewerControl.Log($"[Recovery] WebView2 ProcessFailed ({kind}); attempting automatic viewer recreation.");
                DetachActiveHandlers();
                DisposePooledViewer();

                if (_crashRecoveryAttempts < 1 && !string.IsNullOrEmpty(_activePath) && File.Exists(_activePath))
                {
                    _crashRecoveryAttempts++;
                    _activeContext = context;
                    context.IsBusy = true;
                    AttachAndLoadViewer(_activePath, _activeMetadata, context);
                }
                else
                {
                    StopWatchdog();
                    context.IsBusy = false;
                }
            };

            viewer.OnModelLoaded += _activeLoadedHandler;
            viewer.OnModelError += _activeErrorHandler;
            viewer.OnProcessFailed += _activeProcessFailedHandler;

            // Watchdog fallback: ensure QuickLook busy overlay is never stuck indefinitely
            _watchdog = new DispatcherTimer
            {
                Interval = TimeSpan.FromSeconds(45)
            };
            _watchdog.Tick += (s, e) =>
            {
                StopWatchdog();
                if (ReferenceEquals(_activeContext, context))
                {
                    context.IsBusy = false;
                }
            };
            _watchdog.Start();

            context.ViewerContent = viewer;
            viewer.LoadFile(path, metadata);
        }

        private static StepViewerControl AcquirePooledViewer()
        {
            if (s_pooledViewer == null || s_pooledViewer.IsDisposed || s_pooledViewer.HasProcessFailed)
            {
                if (s_pooledViewer != null)
                {
                    DisposePooledViewer();
                }
                s_pooledViewer = new StepViewerControl();
            }
            return s_pooledViewer;
        }

        private static void DetachFromParent(StepViewerControl viewer)
        {
            if (viewer == null)
                return;

            try
            {
                if (viewer.Parent is ContentControl contentHost && ReferenceEquals(contentHost.Content, viewer))
                {
                    contentHost.Content = null;
                }
                else if (viewer.Parent is Panel panelHost)
                {
                    panelHost.Children.Remove(viewer);
                }
                else if (viewer.Parent is Decorator decoratorHost && ReferenceEquals(decoratorHost.Child, viewer))
                {
                    decoratorHost.Child = null;
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"DetachFromParent warning: {ex.Message}");
            }
        }

        private void DetachActiveHandlers()
        {
            var viewer = s_pooledViewer;
            if (viewer != null)
            {
                if (_activeLoadedHandler != null)
                {
                    viewer.OnModelLoaded -= _activeLoadedHandler;
                }
                if (_activeErrorHandler != null)
                {
                    viewer.OnModelError -= _activeErrorHandler;
                }
                if (_activeProcessFailedHandler != null)
                {
                    viewer.OnProcessFailed -= _activeProcessFailedHandler;
                }
            }

            _activeLoadedHandler = null;
            _activeErrorHandler = null;
            _activeProcessFailedHandler = null;
            _activeContext = null;
        }

        private void StopWatchdog()
        {
            if (_watchdog != null)
            {
                _watchdog.Stop();
                _watchdog = null;
            }
        }

        internal static bool CanOwnerResetPool(long ownerToken, long currentActiveOwnerToken)
        {
            return ownerToken != 0 && ownerToken == currentActiveOwnerToken;
        }

        public void Cleanup()
        {
            StopWatchdog();
            DetachActiveHandlers();

            // Guard static s_pooledViewer ownership so an older Plugin instance's late Cleanup()
            // during rapid arrow-key navigation never calls ResetForPool() on a newer instance's viewer.
            bool isStillOwner = CanOwnerResetPool(_ownedToken, Volatile.Read(ref s_activeOwnerToken));
            _ownedToken = 0;

            if (isStillOwner && s_pooledViewer != null && !s_pooledViewer.IsDisposed)
            {
                try
                {
                    s_pooledViewer.ResetForPool();
                    DetachFromParent(s_pooledViewer);
                }
                catch (Exception ex)
                {
                    StepViewerControl.Log($"Pooled viewer reset error: {ex.Message}");
                }
            }
        }
    }
}
