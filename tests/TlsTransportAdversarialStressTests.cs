using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Net;
using System.Reflection;
using System.Reflection.Emit;
using System.Security.Authentication;
using System.Threading;
using System.Threading.Tasks;
using Xunit;
using QuickLook.Plugin.StepViewer;

namespace QuickLook.Plugin.StepViewer.Tests
{
    [CollectionDefinition("ServicePointManager", DisableParallelization = true)]
    public class ServicePointManagerCollectionDefinition
    {
    }

    /// <summary>
    /// Adversarial stress tests for SEC-06 Transport Security Protocols.
    /// Verifies per-handler TLS 1.2/1.3 enforcement via HttpClientHandler, absence of obsolete WebClient
    /// and process-wide ServicePointManager mutations, CancellationToken support, and concurrency safety.
    /// </summary>
    [Collection("ServicePointManager")]
    public class TlsTransportAdversarialStressTests
    {
        [Fact]
        public void PerHandlerTlsHardening_EnforcesTls12AndTls13WithoutMutatingProcessGlobalServicePointManager()
        {
            var previousProtocols = ServicePointManager.SecurityProtocol;
            try
            {
                // Adversarially set process-global protocol to legacy value and verify PluginUpdateService
                // enforces TLS 1.2/1.3 on its own HttpClientHandler without mutating global host state.
                var legacyBaseline = SecurityProtocolType.SystemDefault;
                ServicePointManager.SecurityProtocol = legacyBaseline;

                var ssl = PluginUpdateService.GetConfiguredSslProtocols();
                Assert.True((ssl & SslProtocols.Tls12) != 0, "Handler must include TLS 1.2.");
                Assert.True((ssl & SslProtocols.Tls13) != 0, "Handler must include TLS 1.3.");
#pragma warning disable CS0618
                Assert.False((ssl & SslProtocols.Ssl3) != 0, "Handler must NOT include SSL 3.0.");
                Assert.False((ssl & SslProtocols.Tls) != 0, "Handler must NOT include TLS 1.0.");
                Assert.False((ssl & SslProtocols.Tls11) != 0, "Handler must NOT include TLS 1.1.");
#pragma warning restore CS0618
                Assert.Equal(SslProtocols.Tls12 | SslProtocols.Tls13, ssl);

                Assert.Equal(legacyBaseline, ServicePointManager.SecurityProtocol);
            }
            finally
            {
                ServicePointManager.SecurityProtocol = previousProtocols;
            }
        }

        [Fact]
        public async Task ResolveExpectedSha256Async_HonorsCancellationTokenWithoutMutatingServicePointManager()
        {
            var previousProtocols = ServicePointManager.SecurityProtocol;
            try
            {
                ServicePointManager.SecurityProtocol = SecurityProtocolType.SystemDefault;

                var dummyUri = new Uri("https://github.com/Mostafa214/QuickLook.Plugin.StepViewer/releases/download/v9.9.9/package.qlplugin");
                using (var cts = new CancellationTokenSource())
                {
                    cts.Cancel();
                    await Assert.ThrowsAnyAsync<OperationCanceledException>(
                        () => PluginUpdateService.ResolveExpectedSha256Async(dummyUri, "v9.9.9", cts.Token));
                }

                Assert.Equal(SecurityProtocolType.SystemDefault, ServicePointManager.SecurityProtocol);
            }
            finally
            {
                ServicePointManager.SecurityProtocol = previousProtocols;
            }
        }

        [Fact]
        public void Concurrency_100ConcurrentThreads_HardenedHandlersAlwaysStrictlyTls12AndTls13()
        {
            const int threadCount = 100;
            const int iterationsPerThread = 50;
            var failures = new ConcurrentBag<string>();
            var countdown = new CountdownEvent(threadCount);
            var startSignal = new ManualResetEventSlim(false);
            var expected = SslProtocols.Tls12 | SslProtocols.Tls13;

            var threads = new Thread[threadCount];
            for (int i = 0; i < threadCount; i++)
            {
                threads[i] = new Thread(() =>
                {
                    countdown.Signal();
                    startSignal.Wait();

                    for (int iter = 0; iter < iterationsPerThread; iter++)
                    {
                        try
                        {
                            var ssl = PluginUpdateService.GetConfiguredSslProtocols();
                            if (ssl != expected)
                            {
                                failures.Add($"Unexpected handler SslProtocols: {ssl}");
                            }
                        }
                        catch (Exception ex)
                        {
                            failures.Add($"Thread encountered exception: {ex.Message}");
                        }
                    }
                });
                threads[i].IsBackground = true;
                threads[i].Start();
            }

            countdown.Wait();
            startSignal.Set();

            for (int i = 0; i < threadCount; i++)
            {
                threads[i].Join();
            }

            Assert.Empty(failures);
        }

        [Fact]
        public void IlAudit_PluginUpdateService_ZeroWebClientAndZeroServicePointManagerMutations()
        {
            var serviceType = typeof(PluginUpdateService);
            var typesToInspect = new List<Type> { serviceType };
            typesToInspect.AddRange(serviceType.GetNestedTypes(BindingFlags.Public | BindingFlags.NonPublic));

            var violations = new List<string>();
            bool foundHttpClientHandler = false;

            foreach (var type in typesToInspect)
            {
                var methods = type.GetMethods(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static | BindingFlags.DeclaredOnly);
                foreach (var method in methods)
                {
                    var body = method.GetMethodBody();
                    if (body == null) continue;

                    InspectMethodIl(body.GetILAsByteArray(), type.Module, $"{type.Name}::{method.Name}", violations, ref foundHttpClientHandler);
                }

                if (type.TypeInitializer != null)
                {
                    var cctorBody = type.TypeInitializer.GetMethodBody();
                    if (cctorBody != null)
                    {
                        InspectMethodIl(cctorBody.GetILAsByteArray(), type.Module, $"{type.Name}::.cctor", violations, ref foundHttpClientHandler);
                    }
                }
            }

            Assert.Empty(violations);
            Assert.True(foundHttpClientHandler, "PluginUpdateService must construct HttpClientHandler for hardened HttpClient transport.");
        }

        private static readonly OpCode[] s_singleByteOpCodes = BuildOpCodeTable(1);
        private static readonly OpCode[] s_twoByteOpCodes = BuildOpCodeTable(2);

        private static OpCode[] BuildOpCodeTable(int size)
        {
            var table = new OpCode[256];
            foreach (var field in typeof(OpCodes).GetFields(BindingFlags.Public | BindingFlags.Static))
            {
                if (field.FieldType == typeof(OpCode))
                {
                    var op = (OpCode)field.GetValue(null);
                    if (op.Size == size)
                    {
                        table[(ushort)op.Value & 0xFF] = op;
                    }
                }
            }
            return table;
        }

        private static void InspectMethodIl(
            byte[] il,
            Module module,
            string ownerName,
            List<string> violations,
            ref bool foundHttpClientHandler)
        {
            int i = 0;
            while (i < il.Length)
            {
                byte code = il[i++];
                OpCode opCode = code == 0xFE && i < il.Length
                    ? s_twoByteOpCodes[il[i++]]
                    : s_singleByteOpCodes[code];

                if ((opCode == OpCodes.Newobj || opCode == OpCodes.Call || opCode == OpCodes.Callvirt) && i + 4 <= il.Length)
                {
                    int token = BitConverter.ToInt32(il, i);
                    try
                    {
                        var callee = module.ResolveMethod(token);
                        if (callee != null)
                        {
                            if (callee.DeclaringType == typeof(WebClient))
                            {
                                violations.Add($"Obsolete WebClient usage detected in {ownerName}");
                            }
                            if (callee.DeclaringType == typeof(ServicePointManager) && callee.Name == "set_SecurityProtocol")
                            {
                                violations.Add($"Process-wide ServicePointManager.SecurityProtocol mutation detected in {ownerName}");
                            }
                            if (callee.DeclaringType != null && callee.DeclaringType.Name == "HttpClientHandler")
                            {
                                foundHttpClientHandler = true;
                            }
                        }
                    }
                    catch (ArgumentException)
                    {
                        // Non-method metadata token in generic/external instruction
                    }
                }

                switch (opCode.OperandType)
                {
                    case OperandType.InlineNone:
                        break;
                    case OperandType.ShortInlineBrTarget:
                    case OperandType.ShortInlineI:
                    case OperandType.ShortInlineVar:
                        i += 1;
                        break;
                    case OperandType.InlineVar:
                        i += 2;
                        break;
                    case OperandType.InlineBrTarget:
                    case OperandType.InlineField:
                    case OperandType.InlineI:
                    case OperandType.InlineMethod:
                    case OperandType.InlineSig:
                    case OperandType.InlineString:
                    case OperandType.InlineTok:
                    case OperandType.InlineType:
                    case OperandType.ShortInlineR:
                        i += 4;
                        break;
                    case OperandType.InlineI8:
                    case OperandType.InlineR:
                        i += 8;
                        break;
                    case OperandType.InlineSwitch:
                        int count = BitConverter.ToInt32(il, i);
                        i += 4 + (count * 4);
                        break;
                }
            }
        }
    }
}
