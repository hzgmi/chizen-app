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
    statusBarIconBrightness: Brightness.light,
    systemNavigationBarColor: Color(0xFF080614),
    systemNavigationBarIconBrightness: Brightness.light,
  ));
  runApp(const ChizenApp());
}

class ChizenApp extends StatelessWidget {
  const ChizenApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      title: 'CHIZEN',
      theme: ThemeData(
        brightness: Brightness.dark,
        useMaterial3: true,
        scaffoldBackgroundColor: const Color(0xFF080614),
        splashFactory: InkSparkle.splashFactory,
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFFEC2A79),
          brightness: Brightness.dark,
        ),
      ),
      home: const RootScreen(),
    );
  }
}

class RootScreen extends StatefulWidget {
  const RootScreen({super.key});

  @override
  State<RootScreen> createState() => _RootScreenState();
}

class _RootScreenState extends State<RootScreen> {
  bool _checking = true;
  bool _failed = false;
  bool _ready = false;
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
    if (_opening || _ready) return;
    _retry?.cancel();
    if (mounted) {
      setState(() {
        _checking = true;
        _failed = false;
      });
    }
    final ok = await _hasInternet();
    if (!mounted || _ready) return;
    if (ok) {
      setState(() {
        _checking = false;
        _failed = false;
        _ready = true;
      });
      return;
    }
    setState(() {
      _checking = false;
      _failed = true;
    });
    _retry?.cancel();
    _retry = Timer(const Duration(seconds: 5), () {
      if (mounted && !_ready) _run();
    });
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
      canPop: _ready,
      child: AnimatedSwitcher(
        duration: const Duration(milliseconds: 420),
        switchInCurve: Curves.easeOutCubic,
        switchOutCurve: Curves.easeInCubic,
        child: _ready
            ? const ProductsScreen(key: ValueKey('products'))
            : _GateView(
                key: const ValueKey('gate'),
                checking: _checking,
                failed: _failed,
                onRetry: _opening ? null : _run,
              ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Gate screen (internet verification)
// ---------------------------------------------------------------------------

class _GateView extends StatelessWidget {
  const _GateView({
    super.key,
    required this.checking,
    required this.failed,
    required this.onRetry,
  });

  final bool checking;
  final bool failed;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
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
                        child: checking ? const _CheckingView(key: ValueKey('checking')) : _FailedView(
                          key: const ValueKey('failed'),
                          onRetry: onRetry,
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
              colors: [Color(0xFFFF5EB3), Color(0xFFB06BFF), Color(0xFF6F9BFF)],
            ).createShader(bounds),
            child: const Text(
              'CHIZEN',
              style: TextStyle(
                fontSize: 36,
                fontWeight: FontWeight.w900,
                letterSpacing: 9,
                color: Colors.white,
                height: 1,
              ),
            ),
          ),
          const SizedBox(height: 10),
          const Text(
            'شيزن',
            style: TextStyle(
              fontSize: 11,
              letterSpacing: 10,
              color: Color(0x8AFFFFFF),
              fontWeight: FontWeight.w600,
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
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        const SizedBox(
          width: 34,
          height: 34,
          child: CircularProgressIndicator(
            strokeWidth: 2.4,
            valueColor: AlwaysStoppedAnimation<Color>(Color(0xFFFF7CC0)),
            backgroundColor: Color(0x29FFFFFF),
          ),
        ),
        const SizedBox(height: 20),
        Text(
          'جارٍ التحقق من الاتصال',
          style: TextStyle(
            fontSize: 15,
            fontWeight: FontWeight.w600,
            color: Colors.white.withValues(alpha: 0.78),
          ),
        ),
      ],
    );
  }
}

class _FailedView extends StatelessWidget {
  const _FailedView({super.key, required this.onRetry});

  final VoidCallback? onRetry;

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
              colors: [Color(0x33FF5EB3), Color(0x337C9BFF)],
            ),
            border: Border.all(color: const Color(0x24FFFFFF)),
          ),
          child: const Icon(Icons.wifi_off_rounded, color: Color(0xFFFF9AD0), size: 32),
        ),
        const SizedBox(height: 22),
        const Text(
          'لا يوجد اتصال بالإنترنت',
          style: TextStyle(
            fontSize: 19,
            fontWeight: FontWeight.w800,
            color: Colors.white,
            height: 1.5,
          ),
        ),
        const SizedBox(height: 8),
        Text(
          'تحقق من الشبكة ثم أعد المحاولة',
          style: TextStyle(
            fontSize: 13,
            height: 1.7,
            color: Colors.white.withValues(alpha: 0.55),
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
  final VoidCallback? onTap;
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
            BoxShadow(color: Color(0x4DEC2A79), blurRadius: 22, offset: Offset(0, 9)),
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
                style: const TextStyle(fontSize: 14.5, fontWeight: FontWeight.w800, color: Colors.white),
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
          colors: [Color(0xFF2A1350), Color(0xFF120A26), Color(0xFF080614)],
          stops: [0, 0.45, 1],
        ),
      ),
      child: Stack(
        children: [
          Positioned(top: -90, left: -70, child: _Glow(color: Color(0x33FF5EB3), size: 260)),
          Positioned(bottom: -120, right: -90, child: _Glow(color: Color(0x267C9BFF), size: 300)),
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

// ---------------------------------------------------------------------------
// Native product list (fast Flutter scrolling)
// ---------------------------------------------------------------------------

class ProductsScreen extends StatefulWidget {
  const ProductsScreen({super.key});

  @override
  State<ProductsScreen> createState() => _ProductsScreenState();
}

class _ProductsScreenState extends State<ProductsScreen> {
  bool _loading = true;
  bool _error = false;
  List<ChzProduct> _all = const [];
  List<ChzProduct> _visible = const [];
  List<ChzCategory> _cats = const [];
  Rates _rates = const Rates(135, 505);
  String _selectedCat = 'all';
  String _query = '';
  final TextEditingController _searchCtrl = TextEditingController();

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  Future<void> _load({bool silent = false}) async {
    if (!silent) {
      setState(() {
        _loading = true;
        _error = false;
      });
    }
    try {
      final products = await _fetchProducts();
      final meta = await _fetchMeta();
      if (!mounted) return;
      setState(() {
        _all = products;
        _rates = meta.rates;
        _cats = meta.categories;
        _loading = false;
        _error = false;
        _applyFilter();
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = _all.isEmpty;
      });
    }
  }

  void _applyFilter() {
    final q = _query.trim().toLowerCase();
    _visible = _all.where((p) {
      if (_selectedCat != 'all' && p.category != _selectedCat) return false;
      if (q.isEmpty) return true;
      return p.name.toLowerCase().contains(q) || p.brand.toLowerCase().contains(q);
    }).toList(growable: false);
  }

  Future<List<ChzProduct>> _fetchProducts() async {
    final out = <ChzProduct>[];
    final seen = <String>{};
    String? token;
    for (int page = 0; page < 5; page++) {
      final params = <String, String>{
        'pageSize': '300',
        'key': _apiKey,
        if (token != null && token.isNotEmpty) 'pageToken': token,
      };
      final uri = Uri.https(
        'firestore.googleapis.com',
        '/v1/projects/cheezan-app/databases/(default)/documents/products',
        params,
      );
      final json = await _fetchJson(uri);
      final docs = (json['documents'] as List?) ?? const [];
      for (final doc in docs) {
        if (doc is Map) {
          final p = ChzProduct.fromDoc(doc.cast<String, dynamic>());
          if (p.name.isNotEmpty && p.id.isNotEmpty && seen.add(p.id)) out.add(p);
        }
      }
      token = json['nextPageToken'] as String?;
      if (token == null || token.isEmpty) break;
    }
    return out;
  }

  Future<_Meta> _fetchMeta() async {
    Rates rates = _rates;
    List<ChzCategory> cats = _cats;
    final results = await Future.wait<Map<String, dynamic>?>([
      _tryJson(Uri.parse('$_fsBase/config/settings?key=$_apiKey')),
      _tryJson(Uri.parse('$_fsBase/config/categories?key=$_apiKey')),
    ]);
    final settings = results[0];
    if (settings != null) rates = _parseRates(settings);
    final categories = results[1];
    if (categories != null) cats = _parseCategories(categories);
    return _Meta(rates: rates, categories: cats);
  }

  Future<Map<String, dynamic>?> _tryJson(Uri uri) async {
    try {
      return await _fetchJson(uri);
    } catch (_) {
      return null;
    }
  }

  Future<Map<String, dynamic>> _fetchJson(Uri uri) async {
    const timeout = Duration(seconds: 12);
    final client = HttpClient()..connectionTimeout = timeout;
    try {
      final request = await client.getUrl(uri).timeout(timeout);
      request.headers.set(HttpHeaders.cacheControlHeader, 'no-store');
      final response = await request.close().timeout(timeout);
      final body = await utf8.decoder.bind(response).join().timeout(timeout);
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw HttpException('HTTP ${response.statusCode}', uri: uri);
      }
      final decoded = jsonDecode(body);
      if (decoded is Map<String, dynamic>) return decoded;
      throw const FormatException('unexpected payload');
    } finally {
      client.close(force: true);
    }
  }

  Rates _parseRates(Map<String, dynamic> doc) {
    final fields = (doc['fields'] as Map?)?.cast<String, dynamic>() ?? const {};
    final rates = _fsValue(fields['rates']);
    final map = rates is Map ? rates.cast<String, dynamic>() : const <String, dynamic>{};
    double pick(dynamic v) {
      if (v is num) return v.toDouble();
      return double.tryParse('$v') ?? 0;
    }

    var sar = pick(map['sarSouth']);
    if (sar <= 0) sar = pick(map['sarRate']);
    if (sar <= 0) sar = pick(_fsValue(fields['sarRate']));
    if (sar <= 0) sar = pick(_fsValue(fields['sarSouth']));
    if (sar <= 0) sar = 135;

    var usd = pick(map['usdSouth']);
    if (usd <= 0) usd = pick(map['usdRate']);
    if (usd <= 0) usd = pick(_fsValue(fields['usdRate']));
    if (usd <= 0) usd = pick(_fsValue(fields['usdSouth']));
    if (usd <= 0) usd = 505;

    return Rates(sar, usd);
  }

  List<ChzCategory> _parseCategories(Map<String, dynamic> doc) {
    final fields = (doc['fields'] as Map?)?.cast<String, dynamic>() ?? const {};
    final list = _fsValue(fields['list']);
    if (list is! List) return const [];
    final out = <ChzCategory>[];
    for (final item in list) {
      if (item is Map) {
        final key = (item['key'] ?? '').toString();
        final name = (item['name'] ?? '').toString();
        if (key.isNotEmpty && name.isNotEmpty) out.add(ChzCategory(key, name));
      }
    }
    return out;
  }

  Future<void> _openProduct(String id) async {
    try {
      await _gateChannel.invokeMethod<void>('openProduct', {'id': id});
    } catch (_) {}
  }

  Future<void> _openStore() async {
    try {
      await _gateChannel.invokeMethod<void>('open');
    } catch (_) {}
  }

  String _catName(String key) {
    for (final c in _cats) {
      if (c.key == key) return c.name;
    }
    return key;
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Stack(
        children: [
          const _Backdrop(),
          SafeArea(
            bottom: false,
            child: Directionality(
              textDirection: TextDirection.rtl,
              child: Column(
                children: [
                  _buildHeader(),
                  Expanded(child: _buildBody()),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildHeader() {
    final cats = <ChzCategory>[
      const ChzCategory('all', 'الكل'),
      ..._cats.where((c) => _all.any((p) => p.category == c.key)),
    ];
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 8, 14, 10),
      decoration: const BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [Color(0xFF14092B), Color(0xCC0C0719)],
        ),
        border: Border(bottom: BorderSide(color: Color(0x1AFFFFFF))),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              ShaderMask(
                blendMode: BlendMode.srcIn,
                shaderCallback: (bounds) => const LinearGradient(
                  colors: [Color(0xFFFF5EB3), Color(0xFFB06BFF), Color(0xFF6F9BFF)],
                ).createShader(bounds),
                child: const Text(
                  'CHIZEN',
                  style: TextStyle(
                    fontSize: 20,
                    fontWeight: FontWeight.w900,
                    letterSpacing: 4,
                    color: Colors.white,
                    height: 1.1,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Text(
                _all.isEmpty ? '' : '${_all.length} منتج',
                style: TextStyle(fontSize: 11, color: Colors.white.withValues(alpha: 0.45)),
              ),
              const Spacer(),
              _StorePill(onTap: _openStore),
            ],
          ),
          const SizedBox(height: 10),
          Container(
            height: 42,
            decoration: BoxDecoration(
              color: const Color(0x14FFFFFF),
              borderRadius: BorderRadius.circular(13),
              border: Border.all(color: const Color(0x1FFFFFFF)),
            ),
            child: TextField(
              controller: _searchCtrl,
              textInputAction: TextInputAction.search,
              style: const TextStyle(fontSize: 13.5, color: Colors.white),
              decoration: InputDecoration(
                isDense: true,
                border: InputBorder.none,
                hintText: 'ابحث عن منتج...',
                hintStyle: TextStyle(fontSize: 13, color: Colors.white.withValues(alpha: 0.38)),
                prefixIcon: Icon(Icons.search_rounded, size: 20, color: Colors.white.withValues(alpha: 0.5)),
                suffixIcon: _query.isEmpty
                    ? null
                    : IconButton(
                        icon: Icon(Icons.close_rounded, size: 18, color: Colors.white.withValues(alpha: 0.5)),
                        onPressed: () {
                          _searchCtrl.clear();
                          setState(() {
                            _query = '';
                            _applyFilter();
                          });
                        },
                      ),
                contentPadding: const EdgeInsets.symmetric(vertical: 11),
              ),
              onChanged: (v) => setState(() {
                _query = v;
                _applyFilter();
              }),
            ),
          ),
          if (cats.length > 1) const SizedBox(height: 10),
          if (cats.length > 1)
            SizedBox(
              height: 34,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: cats.length,
                separatorBuilder: (_, __) => const SizedBox(width: 8),
                itemBuilder: (context, i) {
                  final c = cats[i];
                  final on = c.key == _selectedCat;
                  return GestureDetector(
                    onTap: () => setState(() {
                      _selectedCat = c.key;
                      _applyFilter();
                    }),
                    child: AnimatedContainer(
                      duration: const Duration(milliseconds: 180),
                      padding: const EdgeInsets.symmetric(horizontal: 14),
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(11),
                        gradient: on
                            ? const LinearGradient(colors: [Color(0xFFEC2A79), Color(0xFF7C3AED)])
                            : null,
                        color: on ? null : const Color(0x12FFFFFF),
                        border: Border.all(color: on ? Colors.transparent : const Color(0x1FFFFFFF)),
                      ),
                      child: Text(
                        c.name,
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w700,
                          color: on ? Colors.white : Colors.white.withValues(alpha: 0.62),
                        ),
                      ),
                    ),
                  );
                },
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildBody() {
    if (_loading) return _skeleton();
    if (_error && _all.isEmpty) return _errorView();
    if (_visible.isEmpty) {
      return Center(
        child: Text(
          'لا توجد منتجات مطابقة',
          style: TextStyle(fontSize: 14, color: Colors.white.withValues(alpha: 0.55)),
        ),
      );
    }
    return RefreshIndicator(
      onRefresh: () => _load(silent: true),
      color: const Color(0xFFFF5EB3),
      backgroundColor: const Color(0xFF1A1030),
      child: GridView.builder(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: EdgeInsets.fromLTRB(14, 14, 14, 28 + MediaQuery.of(context).padding.bottom),
        gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
          crossAxisCount: 2,
          mainAxisSpacing: 12,
          crossAxisSpacing: 12,
          mainAxisExtent: 286,
        ),
        cacheExtent: 900,
        itemCount: _visible.length,
        itemBuilder: (context, i) {
          final p = _visible[i];
          return RepaintBoundary(
            key: ValueKey(p.id),
            child: _ProductCard(
              product: p,
              rates: _rates,
              catName: _catName(p.category),
              onTap: () => _openProduct(p.id),
            ),
          );
        },
      ),
    );
  }

  Widget _errorView() {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.cloud_off_rounded, size: 46, color: Colors.white.withValues(alpha: 0.35)),
          const SizedBox(height: 14),
          const Text(
            'تعذر تحميل المنتجات',
            style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: Colors.white),
          ),
          const SizedBox(height: 16),
          _GradientButton(label: 'إعادة المحاولة', width: 180, onTap: () => _load()),
          const SizedBox(height: 10),
          TextButton(
            onPressed: _openStore,
            child: Text(
              'فتح المتجر',
              style: TextStyle(fontSize: 13, color: Colors.white.withValues(alpha: 0.6)),
            ),
          ),
        ],
      ),
    );
  }

  Widget _skeleton() {
    return GridView.builder(
      physics: const NeverScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(14, 14, 14, 28),
      gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
        crossAxisCount: 2,
        mainAxisSpacing: 12,
        crossAxisSpacing: 12,
        mainAxisExtent: 286,
      ),
      itemCount: 6,
      itemBuilder: (context, i) {
        return Container(
          decoration: BoxDecoration(
            color: const Color(0x0DFFFFFF),
            borderRadius: BorderRadius.circular(18),
            border: Border.all(color: const Color(0x14FFFFFF)),
          ),
          child: Column(
            children: [
              Expanded(
                child: Center(
                  child: SizedBox(
                    width: 26,
                    height: 26,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      valueColor: const AlwaysStoppedAnimation<Color>(Color(0x33FF7CC0)),
                      backgroundColor: Colors.white.withValues(alpha: 0.04),
                    ),
                  ),
                ),
              ),
              Container(
                height: 78,
                margin: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: Colors.white.withValues(alpha: 0.04),
                  borderRadius: BorderRadius.circular(10),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

class _StorePill extends StatelessWidget {
  const _StorePill({required this.onTap});

  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(22),
        child: Ink(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(22),
            gradient: const LinearGradient(colors: [Color(0xFFEC2A79), Color(0xFF7C3AED)]),
            boxShadow: const [BoxShadow(color: Color(0x40EC2A79), blurRadius: 14, offset: Offset(0, 5))],
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: const [
              Icon(Icons.storefront_rounded, size: 16, color: Colors.white),
              SizedBox(width: 6),
              Text(
                'المتجر',
                style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w800, color: Colors.white),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ProductCard extends StatelessWidget {
  const _ProductCard({
    required this.product,
    required this.rates,
    required this.catName,
    required this.onTap,
  });

  final ChzProduct product;
  final Rates rates;
  final String catName;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final price = product.yer(rates);
    final old = product.oldYer(rates);
    final hasOld = old > price && price > 0;
    final disc = hasOld ? ((1 - price / old) * 100).round() : 0;
    final sar = price / (rates.sar > 0 ? rates.sar : 135);
    final usd = price / (rates.usd > 0 ? rates.usd : 505);

    return Material(
      color: const Color(0xFF150D2A),
      borderRadius: BorderRadius.circular(18),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Container(
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(18),
            border: Border.all(color: const Color(0x1FFFFFFF)),
            gradient: const LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [Color(0xFF1B1136), Color(0xFF120B24)],
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Expanded(
                child: Stack(
                  fit: StackFit.expand,
                  children: [
                    _ProductImage(url: product.image),
                    if (disc > 0)
                      Positioned(
                        top: 8,
                        right: 8,
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                          decoration: BoxDecoration(
                            color: const Color(0xFFEC2A79),
                            borderRadius: BorderRadius.circular(8),
                          ),
                          child: Text(
                            '-$disc%',
                            style: const TextStyle(
                              fontSize: 10.5,
                              fontWeight: FontWeight.w900,
                              color: Colors.white,
                            ),
                          ),
                        ),
                      ),
                    if (product.brand.isNotEmpty)
                      Positioned(
                        bottom: 0,
                        left: 0,
                        right: 0,
                        child: Container(
                          padding: const EdgeInsets.fromLTRB(8, 14, 8, 6),
                          decoration: const BoxDecoration(
                            gradient: LinearGradient(
                              begin: Alignment.topCenter,
                              end: Alignment.bottomCenter,
                              colors: [Colors.transparent, Color(0xCC0B0618)],
                            ),
                          ),
                          child: Text(
                            product.brand,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 10,
                              fontWeight: FontWeight.w700,
                              color: Colors.white.withValues(alpha: 0.72),
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(10, 8, 10, 10),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      product.name,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 12.5,
                        height: 1.35,
                        fontWeight: FontWeight.w700,
                        color: Colors.white,
                      ),
                    ),
                    const SizedBox(height: 6),
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.baseline,
                      textBaseline: TextBaseline.alphabetic,
                      children: [
                        Flexible(
                          child: Text(
                            '${money(price)} YER',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 14,
                              fontWeight: FontWeight.w900,
                              color: Color(0xFFFF7CC0),
                            ),
                          ),
                        ),
                        if (hasOld) ...[
                          const SizedBox(width: 5),
                          Text(
                            money(old),
                            style: TextStyle(
                              fontSize: 10.5,
                              color: Colors.white.withValues(alpha: 0.35),
                              decoration: TextDecoration.lineThrough,
                            ),
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 3),
                    Text(
                      '${money(sar, dec: 2)} ر.س  •  \$${money(usd, dec: 2)}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 10, color: Colors.white.withValues(alpha: 0.42)),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ProductImage extends StatelessWidget {
  const _ProductImage({required this.url});

  final String url;

  @override
  Widget build(BuildContext context) {
    if (url.isEmpty) return const _ImageFallback();
    return Image.network(
      url,
      fit: BoxFit.cover,
      cacheWidth: 520,
      filterQuality: FilterQuality.low,
      gaplessPlayback: true,
      frameBuilder: (context, child, frame, wasSync) {
        if (wasSync || frame != null) {
          return AnimatedOpacity(
            opacity: 1,
            duration: const Duration(milliseconds: 220),
            child: child,
          );
        }
        return const _ImageFallback();
      },
      errorBuilder: (_, __, ___) => const _ImageFallback(),
    );
  }
}

class _ImageFallback extends StatelessWidget {
  const _ImageFallback();

  @override
  Widget build(BuildContext context) {
    return Container(
      color: const Color(0xFF1E1438),
      child: Icon(
        Icons.image_outlined,
        size: 30,
        color: Colors.white.withValues(alpha: 0.18),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

class Rates {
  const Rates(this.sar, this.usd);
  final double sar;
  final double usd;
}

class ChzCategory {
  const ChzCategory(this.key, this.name);
  final String key;
  final String name;
}

class _Meta {
  const _Meta({required this.rates, required this.categories});
  final Rates rates;
  final List<ChzCategory> categories;
}

class ChzProduct {
  ChzProduct({
    required this.id,
    required this.name,
    required this.image,
    required this.brand,
    required this.category,
    required this.currency,
    required this.rawPrice,
    required this.rawOld,
    required this.priceYER,
    required this.oldPriceYER,
  });

  final String id;
  final String name;
  final String image;
  final String brand;
  final String category;
  final String currency;
  final double rawPrice;
  final double rawOld;
  final double? priceYER;
  final double? oldPriceYER;

  static ChzProduct fromDoc(Map<String, dynamic> doc) {
    final fields = (doc['fields'] as Map?)?.cast<String, dynamic>() ?? const {};
    dynamic v(String key) => _fsValue(fields[key]);

    final path = (doc['name'] ?? '').toString();
    final id = path.split('/').last;
    final name = (v('name') ?? '').toString();
    final brand = (v('brand') ?? '').toString();
    final category = (v('category') ?? '').toString();
    final currency = (v('currency') ?? v('baseCurrency') ?? '').toString();

    var image = (v('image') ?? v('img') ?? '').toString();
    final images = v('images');
    if (image.isEmpty && images is List && images.isNotEmpty) {
      final first = images.first;
      if (first is Map) {
        image = (first['url'] ?? first['src'] ?? first['image'] ?? '').toString();
      } else {
        image = first.toString();
      }
    }

    double numOf(dynamic x) {
      if (x is num) return x.toDouble();
      return double.tryParse('$x') ?? 0;
    }

    final basePrice = numOf(v('basePrice'));
    final price = numOf(v('price'));
    final priceYER = v('priceYER') == null ? null : numOf(v('priceYER'));
    final oldPrice = numOf(v('oldPrice'));
    final old = numOf(v('old'));
    final oldPriceYER = v('oldPriceYER') == null ? null : numOf(v('oldPriceYER'));

    final rawPrice = basePrice > 0 ? basePrice : price;
    var rawOld = oldPrice > 0 ? oldPrice : old;
    if (rawOld <= 0) rawOld = oldPriceYER ?? 0;

    return ChzProduct(
      id: id,
      name: name.trim(),
      image: image.trim(),
      brand: brand.trim(),
      category: category.trim(),
      currency: _normalizeCurrency(currency, priceYER != null),
      rawPrice: rawPrice,
      rawOld: rawOld,
      priceYER: priceYER,
      oldPriceYER: oldPriceYER,
    );
  }

  static String _normalizeCurrency(String raw, bool hasYer) {
    final c = raw.toUpperCase().trim();
    if (c.contains('SAR') || raw.contains('ر.س')) return 'SAR';
    if (c.contains('USD') || raw.contains('دولار') || c == r'$') return 'USD';
    if (c.contains('YER') || raw.contains('ريال') || raw.contains('ر.ي')) return 'YER';
    return hasYer ? 'YER' : 'SAR';
  }

  double yer(Rates rates) {
    var value = rawPrice;
    if (value <= 0) value = priceYER ?? 0;
    if (currency == 'SAR') return value * rates.sar;
    if (currency == 'USD') return value * rates.usd;
    return priceYER ?? value;
  }

  double oldYer(Rates rates) {
    var value = rawOld;
    if (value <= 0) value = oldPriceYER ?? 0;
    if (value <= 0) return 0;
    if (currency == 'SAR') return value * rates.sar;
    if (currency == 'USD') return value * rates.usd;
    return oldPriceYER ?? value;
  }
}

dynamic _fsValue(dynamic node) {
  if (node is! Map) return node;
  final m = node.cast<String, dynamic>();
  if (m.containsKey('stringValue')) return m['stringValue'];
  if (m.containsKey('integerValue')) return num.tryParse('${m['integerValue']}') ?? 0;
  if (m.containsKey('doubleValue')) {
    final v = m['doubleValue'];
    return v is num ? v : num.tryParse('$v') ?? 0;
  }
  if (m.containsKey('booleanValue')) return m['booleanValue'];
  if (m.containsKey('timestampValue')) return m['timestampValue'];
  if (m.containsKey('nullValue')) return null;
  if (m.containsKey('arrayValue')) {
    final values = (m['arrayValue'] as Map?)?['values'];
    if (values is List) return values.map(_fsValue).toList(growable: false);
    return const [];
  }
  if (m.containsKey('mapValue')) {
    final fields = (m['mapValue'] as Map?)?['fields'];
    if (fields is Map) {
      return {
        for (final entry in fields.entries) '${entry.key}': _fsValue(entry.value),
      };
    }
    return const <String, dynamic>{};
  }
  return null;
}

String money(num value, {int dec = 0}) {
  final raw = dec <= 0 ? value.round().toString() : value.toStringAsFixed(dec);
  var intPart = raw;
  var fraction = '';
  final dot = raw.indexOf('.');
  if (dot >= 0) {
    intPart = raw.substring(0, dot);
    fraction = raw.substring(dot);
  }
  final buffer = StringBuffer();
  for (int i = 0; i < intPart.length; i++) {
    if (i > 0 && (intPart.length - i) % 3 == 0) buffer.write(',');
    buffer.write(intPart[i]);
  }
  return '$buffer$fraction';
}
