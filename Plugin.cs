using System;
using System.IO;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using QuickLook.Common.Plugin;

namespace QuickLook.Plugin.StepViewer
{
    public class Plugin : IViewer
    {
        private static readonly string[] SupportedExtensions =
        {
            ".step", ".stp", ".p21", ".iges", ".igs", ".brep",
            ".sldprt", ".sldasm",
            ".stl", ".3mf", ".obj", ".ply", ".glb", ".gltf"
        };

        private static readonly object s_shutdownHookLock = new object();
        private static bool s_shutdownHookRegistered;
        private static StepViewerControl s_pooledViewer;

        private ContextObject _activeContext;
        private EventHandler _activeLoadedHandler;
        private EventHandler<string> _activeErrorHandler;
        private DispatcherTimer _watchdog;

        /// <summary>
        /// Higher priority than default viewers (0) so CAD and 3D mesh files are exclusively routed here.
        /// </summary>
        public int Priority => 15;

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

            _activeContext = context;
            context.IsBusy = true;

            var metadata = StepMetadataParser.ExtractMetadata(path);
            context.Title = metadata.GetFormattedTitle(Path.GetFileName(path));

            StepViewerControl viewer = AcquirePooledViewer();
            DetachFromParent(viewer);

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

            viewer.OnModelLoaded += _activeLoadedHandler;
            viewer.OnModelError += _activeErrorHandler;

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
            if (s_pooledViewer == null || s_pooledViewer.IsDisposed)
            {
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
            }

            _activeLoadedHandler = null;
            _activeErrorHandler = null;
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

        public void Cleanup()
        {
            StopWatchdog();
            DetachActiveHandlers();

            if (s_pooledViewer != null && !s_pooledViewer.IsDisposed)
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
