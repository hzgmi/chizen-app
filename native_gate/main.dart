import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

const MethodChannel _gateChannel = MethodChannel('chizen/gate');
const String _apiKey = 'AIzaSyC0Lux7QGw4sBCa69Cw8IDXyNw65I4xxx4';
const String _fsBase =
    'https://firestore.googleapis.com/v1/projects/cheezan-app/databases/(default)/documents';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  SystemChrome.setSystemUIOverlayStyle(const SystemUiOverlayStyle(
    statusBarColor: Colors.transparent,
    statusBarIconBrightness: Brightness.dark,
    systemNavigationBarColor: Color(0xFFF8FAFC),
    systemNavigationBarIconBrightness: Brightness.dark,
  ));
  runApp(const ChizenGateApp());
}

class ChizenGateApp extends StatelessWidget {
  const ChizenGateApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      title: 'CHIZEN',
      theme: ThemeData(
        brightness: Brightness.light,
        useMaterial3: true,
        scaffoldBackgroundColor: const Color(0xFFF8FAFC),
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFFEC2A79),
          brightness: Brightness.light,
        ),
      ),
      home: const GateScreen(),
    );
  }
}

/// شاشة فحص الإنترنت فقط — بعد النجاح يُفتح المتجر الأصلي (نفس الشكل والبطاقات).
class GateScreen extends StatefulWidget {
  const GateScreen({super.key});

  @override
  State<GateScreen> createState() => _GateScreenState();
}

class _GateScreenState extends State<GateScreen> {
  bool _checking = true;
  bool _failed = false;
  bool _opening = false;
  Timer? _retry;

  @override
  void initState() {
    super.initState();
    _run();
  }

  @override
  void dispose() {
    _retry?.cancel();
    super.dispose();
  }

  Future<void> _run() async {
    if (_opening) return;
    _retry?.cancel();
    if (mounted) {
      setState(() {
        _checking = true;
        _failed = false;
      });
    }
    final ok = await _hasInternet();
    if (!mounted || _opening) return;
    if (ok) {
      setState(() {
        _checking = false;
        _failed = false;
      });
      await _openStore();
      return;
    }
    setState(() {
      _checking = false;
      _failed = true;
    });
    _retry = Timer(const Duration(seconds: 5), () {
      if (mounted && !_opening) _run();
    });
  }

  Future<void> _openStore() async {
    if (_opening) return;
    _opening = true;
    try {
      await _gateChannel.invokeMethod<void>('open');
    } catch (_) {
      _opening = false;
      if (!mounted) return;
      setState(() {
        _checking = false;
        _failed = true;
      });
      _retry?.cancel();
      _retry = Timer(const Duration(seconds: 3), () {
        if (mounted) _run();
      });
    }
  }

  Future<bool> _hasInternet() async {
    final results = await Future.wait<bool>([_checkIpify(), _checkIpwho()]);
    if (results.contains(true)) return true;
    return _reachFirestore();
  }

  Future<bool> _checkIpify() async {
    final json = await _getJson(Uri.parse('https://api.ipify.org?format=json'));
    final ip = json?['ip'];
    return ip is String && _isIp(ip);
  }

  Future<bool> _checkIpwho() async {
    final json = await _getJson(Uri.parse('https://ipwho.is/?fields=success,ip'));
    if (json == null) return false;
    final ip = json['ip'];
    return json['success'] != false && ip is String && _isIp(ip);
  }

  static final RegExp _ipPattern = RegExp(r'^[0-9a-fA-F:.]{3,}$');
  bool _isIp(String value) => _ipPattern.hasMatch(value.trim());

  Future<Map<String, dynamic>?> _getJson(Uri uri) async {
    const timeout = Duration(seconds: 6);
    final client = HttpClient()..connectionTimeout = timeout;
    try {
      final request = await client.getUrl(uri).timeout(timeout);
      request.headers.set(HttpHeaders.cacheControlHeader, 'no-store');
      request.headers.set(HttpHeaders.connectionHeader, 'close');
      final response = await request.close().timeout(timeout);
      final body = await utf8.decoder.bind(response).join().timeout(timeout);
      if (response.statusCode < 200 || response.statusCode >= 300) return null;
      final decoded = jsonDecode(body);
      return decoded is Map<String, dynamic> ? decoded : null;
    } catch (_) {
      return null;
    } finally {
      client.close(force: true);
    }
  }

  Future<bool> _reachFirestore() async {
    const timeout = Duration(seconds: 7);
    final client = HttpClient()..connectionTimeout = timeout;
    try {
      final request = await client
          .getUrl(Uri.parse('$_fsBase/config/ai?key=$_apiKey'))
          .timeout(timeout);
      request.headers.set(HttpHeaders.cacheControlHeader, 'no-store');
      final response = await request.close().timeout(timeout);
      await response.drain<void>().timeout(timeout);
      return response.statusCode > 0;
    } catch (_) {
      return false;
    } finally {
      client.close(force: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: false,
      child: Scaffold(
        body: Stack(
          children: [
            const _Backdrop(),
            SafeArea(
              child: Center(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 32),
                  child: Directionality(
                    textDirection: TextDirection.rtl,
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const _Brand(),
                        const SizedBox(height: 46),
                        AnimatedSwitcher(
                          duration: const Duration(milliseconds: 380),
                          switchInCurve: Curves.easeOutCubic,
                          switchOutCurve: Curves.easeInCubic,
                          transitionBuilder: (child, animation) {
                            return FadeTransition(
                              opacity: animation,
                              child: ScaleTransition(
                                scale: Tween<double>(begin: 0.96, end: 1).animate(animation),
                                child: child,
                              ),
                            );
                          },
                          child: (_checking || _opening)
                              ? const _CheckingView(key: ValueKey('checking'))
                              : _FailedView(
                                  key: const ValueKey('failed'),
                                  onRetry: _run,
                                ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _Brand extends StatelessWidget {
  const _Brand();

  @override
  Widget build(BuildContext context) {
    return TweenAnimationBuilder<double>(
      tween: Tween<double>(begin: 0, end: 1),
      duration: const Duration(milliseconds: 650),
      curve: Curves.easeOut,
      builder: (context, value, child) {
        return Opacity(
          opacity: value,
          child: Transform.translate(offset: Offset(0, 8 * (1 - value)), child: child),
        );
      },
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          ShaderMask(
            blendMode: BlendMode.srcIn,
            shaderCallback: (bounds) => const LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [Color(0xFFEC2A79), Color(0xFF8B5CF6), Color(0xFF2563EB)],
            ).createShader(bounds),
            child: const Text(
              'CHIZEN',
              style: TextStyle(
                fontSize: 34,
                fontWeight: FontWeight.w900,
                letterSpacing: 8,
                color: Colors.white,
                height: 1,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _CheckingView extends StatelessWidget {
  const _CheckingView({super.key});

  @override
  Widget build(BuildContext context) {
    return const SizedBox(
      width: 30,
      height: 30,
      child: CircularProgressIndicator(
        strokeWidth: 2.4,
        valueColor: AlwaysStoppedAnimation<Color>(Color(0xFFEC2A79)),
        backgroundColor: Color(0x140F172A),
      ),
    );
  }
}

class _FailedView extends StatelessWidget {
  const _FailedView({super.key, required this.onRetry});

  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: 74,
          height: 74,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            gradient: const LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [Color(0xFFFCE7F3), Color(0xFFEDE9FE)],
            ),
            border: Border.all(color: const Color(0xFFE2E8F0)),
          ),
          child: const Icon(Icons.wifi_off_rounded, color: Color(0xFFEC2A79), size: 32),
        ),
        const SizedBox(height: 22),
        const Text(
          'لا يوجد اتصال بالإنترنت',
          style: TextStyle(
            fontSize: 19,
            fontWeight: FontWeight.w800,
            color: Color(0xFF0F172A),
            height: 1.5,
          ),
        ),
        const SizedBox(height: 8),
        const Text(
          'تحقق من الشبكة ثم أعد المحاولة',
          style: TextStyle(
            fontSize: 13,
            height: 1.7,
            color: Color(0xFF64748B),
          ),
        ),
        const SizedBox(height: 24),
        _GradientButton(label: 'إعادة المحاولة', onTap: onRetry),
      ],
    );
  }
}

class _GradientButton extends StatelessWidget {
  const _GradientButton({required this.label, required this.onTap, this.width = 220});

  final String label;
  final VoidCallback onTap;
  final double width;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: width,
      height: 50,
      child: DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(16),
          gradient: const LinearGradient(colors: [Color(0xFFEC2A79), Color(0xFF7C3AED)]),
          boxShadow: const [
            BoxShadow(color: Color(0x33EC2A79), blurRadius: 22, offset: Offset(0, 9)),
          ],
        ),
        child: Material(
          color: Colors.transparent,
          child: InkWell(
            borderRadius: BorderRadius.circular(16),
            onTap: onTap,
            child: Center(
              child: Text(
                label,
                style: const TextStyle(
                  fontSize: 14.5,
                  fontWeight: FontWeight.w800,
                  color: Colors.white,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _Backdrop extends StatelessWidget {
  const _Backdrop();

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: const BoxDecoration(
        gradient: RadialGradient(
          center: Alignment(-0.8, -1.1),
          radius: 1.2,
          colors: [Color(0xFFFFFFFF), Color(0xFFF4F6FB), Color(0xFFEEF1F7)],
          stops: [0, 0.45, 1],
        ),
      ),
      child: Stack(
        children: [
          Positioned(top: -90, left: -70, child: _Glow(color: Color(0x1FFF5EB3), size: 260)),
          Positioned(bottom: -120, right: -90, child: _Glow(color: Color(0x1F7C9BFF), size: 300)),
        ],
      ),
    );
  }
}

class _Glow extends StatelessWidget {
  const _Glow({required this.color, required this.size});

  final Color color;
  final double size;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        gradient: RadialGradient(colors: [color, color.withValues(alpha: 0)]),
      ),
    );
  }
}
