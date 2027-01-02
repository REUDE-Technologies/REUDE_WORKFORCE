// Build on the target Windows account. The resource contains a user-protected
// signing key, not an app password. The only network destination is the staff site.
using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;

[assembly: AssemblyTitle("REUDE Admin Setup")]
[assembly: AssemblyCompany("REUDE Technologies")]
[assembly: AssemblyProduct("REUDE Workforce")]
[assembly: AssemblyVersion("3.2.1.0")]

internal static class WorkforceAdmin {
    private const string Origin = "https://workforce.reude.tech";
    private const string Room = "reude-workforce-staff-v2";
    private const string Title = "REUDE Workforce  |  Admin setup";
    private static readonly Encoding Text = new UTF8Encoding(false);
    private static string Base64Url(byte[] bytes) {
        return Convert.ToBase64String(bytes).Replace('+', '-').Replace('/', '_').TrimEnd('=');
    }
    private static string RandomText() {
        byte[] bytes = new byte[24];
        using (var rng = RandomNumberGenerator.Create()) { rng.GetBytes(bytes); }
        return Base64Url(bytes);
    }
    private static string Issue() {
        byte[] sealedKey;
        using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("Workforce.Device"))
        using (var reader = new BinaryReader(stream)) {
            sealedKey = reader.ReadBytes(4096);
        }
        byte[] key = ProtectedData.Unprotect(sealedKey, Text.GetBytes(Origin + "\n" + Room), DataProtectionScope.CurrentUser);
        try {
            using (var local = CngKey.Import(key, CngKeyBlobFormat.EccPrivateBlob))
            using (var signer = new ECDsaCng(local)) {
                signer.HashAlgorithm = CngAlgorithm.Sha256;
                var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture);
                var prefix = now + "." + RandomText();
                var message = Text.GetBytes("REUDE first Admin v1\n" + Origin + "\n" + Room + "\n" + prefix);
                var sig = signer.SignData(message);
                if (!signer.VerifyData(message, sig)) throw new CryptographicException();
                return prefix + "." + Base64Url(sig);
            }
        } finally {
            Array.Clear(key, 0, key.Length);
        }
    }
    // A one-use loopback redirect keeps the signed invitation out of command-line
    // arguments and the clipboard. Only the fixed, trusted HTTPS host receives it.
    private static bool Launch(string grant) {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.ExclusiveAddressUse = true;
        listener.Start(3);
        try {
            string host = "127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port.ToString(CultureInfo.InvariantCulture);
            string path = "/" + RandomText();
            string start = "http://" + host + path;
            string browser = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                @"Google\Chrome\Application\chrome.exe");
            if (File.Exists(browser)) {
                Process.Start(new ProcessStartInfo(browser, "--new-tab " + start) { UseShellExecute = false });
            } else {
                Process.Start(new ProcessStartInfo(start) { UseShellExecute = true });
            }
            var until = Stopwatch.StartNew();
            while (until.Elapsed.TotalSeconds < 40) {
                if (!listener.Pending()) { System.Threading.Thread.Sleep(60); continue; }
                using (var client = listener.AcceptTcpClient()) {
                    client.ReceiveTimeout = 1800;
                    client.SendTimeout = 1800;
                    try {
                        using (var stream = client.GetStream()) {
                            byte[] bytes = new byte[12000];
                            int count = 0;
                            string request = "";
                            while (count < bytes.Length && !request.Contains("\r\n\r\n")) {
                                int n = stream.Read(bytes, count, bytes.Length - count);
                                if (n == 0) break;
                                count += n;
                                request = Encoding.ASCII.GetString(bytes, 0, count);
                            }
                            bool ok = request.StartsWith("GET " + path + " HTTP/1.1\r\n", StringComparison.Ordinal)
                                && request.IndexOf("\r\nHost: " + host + "\r\n", StringComparison.OrdinalIgnoreCase) >= 0
                                && request.IndexOf("\r\nSec-Fetch-Mode: navigate\r\n", StringComparison.OrdinalIgnoreCase) >= 0
                                && request.IndexOf("\r\nSec-Fetch-Site: none\r\n", StringComparison.OrdinalIgnoreCase) >= 0;
                            string status = ok ? "303 See Other\r\nLocation: " + Origin + "/#first-admin=" + grant : "404 Not Found";
                            byte[] response = Encoding.ASCII.GetBytes("HTTP/1.1 " + status + "\r\n" +
                                "Cache-Control: private, no-store\r\nReferrer-Policy: no-referrer\r\n" +
                                "Content-Length: 0\r\nConnection: close\r\n\r\n");
                            stream.Write(response, 0, response.Length);
                            if (ok) return true;
                        }
                    } catch (IOException) { /* The preconnected tab may have been closed. */ }
                }
            }
            return false;
        } finally { listener.Stop(); }
    }
    private static int CheckOnly(string proof) {
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        var req = (HttpWebRequest)WebRequest.Create(Origin + "/api/setup");
        req.Method = "POST";
        req.ContentType = "application/json";
        req.AllowAutoRedirect = false;
        req.Timeout = 13000;
        req.Headers["Origin"] = Origin;
        req.Headers["Sec-Fetch-Site"] = "same-origin";
        var bytes = Text.GetBytes("{\"intent\":\"check\",\"grant\":\"" + proof + "\"}");
        req.ContentLength = bytes.Length;
        using (var write = req.GetRequestStream()) { write.Write(bytes, 0, bytes.Length); }
        using (var response = (HttpWebResponse)req.GetResponse())
        using (var reader = new StreamReader(response.GetResponseStream())) {
            return response.StatusCode == HttpStatusCode.OK && reader.ReadToEnd().Contains("\"ready\":true") ? 0 : 4;
        }
    }
    [STAThread]
    private static int Main(string[] args) {
        bool quiet = args.Length > 0;
        try {
            string proof = Issue();
            if (quiet) {
                if (args.Length == 1 && args[0] == "--self-test") return proof.Length == 130 ? 0 : 2;
                if (args.Length == 1 && args[0] == "--check-only") return CheckOnly(proof);
                return 3;
            }
            if (Launch(proof)) return 0;
            MessageBox.Show("Open the launcher again with Chrome available. No login has been created by this launcher.", Title);
        } catch (CryptographicException) {
            if (!quiet) MessageBox.Show("Open this launcher from the Windows account that set up REUDE Workforce.", Title);
            return 5;
        } catch (WebException error) {
            var response = error.Response as HttpWebResponse;
            return response == null ? 1000 + (int)error.Status : (int)response.StatusCode;
        } catch (Exception) {
            if (!quiet) MessageBox.Show("Could not open private setup. Please use the original setup PC and try again.", Title);
        }
        return 1;
    }
}
