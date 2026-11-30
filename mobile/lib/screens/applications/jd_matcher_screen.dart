import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_theme.dart';
import '../../models/application_model.dart';
import '../../models/career_companion_model.dart';
import '../../providers/application_provider.dart';
import '../../providers/career_provider.dart';
import '../../providers/cv_provider.dart';
import '../../widgets/placeholder_rich_text.dart';

class JdMatcherScreen extends ConsumerStatefulWidget {
  final int initialTabIndex; // 0 = Match JD, 1 = Tracker
  final Future<bool> Function()? onApplicationSaved;
  final Future<void> Function()? onApplicationChanged;

  const JdMatcherScreen({
    super.key,
    this.initialTabIndex = 0,
    this.onApplicationSaved,
    this.onApplicationChanged,
  });

  @override
  ConsumerState<JdMatcherScreen> createState() => _JdMatcherScreenState();
}

class _JdMatcherScreenState extends ConsumerState<JdMatcherScreen> {
  final _companyCtrl = TextEditingController();
  final _roleCtrl = TextEditingController();
  final _jdCtrl = TextEditingController();
  final Set<String> _expandedAppIds = {};

  late int _activeTab;
  String? _validationError;
  String? _selectedScanToken;

  @override
  void initState() {
    super.initState();
    _activeTab = widget.initialTabIndex.clamp(0, 1);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      ref.read(careerProvider.notifier).syncFromBackend();
    });
  }

  List<_ScannedCvOption> _buildScannedCvOptions(
    UserCareerProfile profile,
    CvScanState cvScan,
  ) {
    final options = <_ScannedCvOption>[];
    final seenTokens = <String>{};

    // Include latest in-session scan first if not already in persisted history
    final activeToken = cvScan.scanToken?.trim();
    if (activeToken != null &&
        activeToken.isNotEmpty &&
        !profile.scoreHistory.any((s) => s.scanToken == activeToken)) {
      seenTokens.add(activeToken);
      options.add(
        _ScannedCvOption(
          scanToken: activeToken,
          fileName: cvScan.fileName?.trim().isNotEmpty == true
              ? cvScan.fileName!.trim()
              : 'Scanned CV.pdf',
          overallScore: cvScan.analysisResult?.overallScore,
          dateLabel: 'Latest',
        ),
      );
    }

    for (final point in profile.scoreHistory.reversed) {
      final token = point.scanToken.trim();
      if (token.isEmpty || seenTokens.contains(token)) continue;
      seenTokens.add(token);
      options.add(
        _ScannedCvOption(
          scanToken: token,
          fileName: point.fileName.trim().isNotEmpty
              ? point.fileName.trim()
              : 'Scanned CV.pdf',
          overallScore: point.overallScore,
          dateLabel: point.createdAtLabel,
        ),
      );
    }

    return options;
  }

  String? _resolveSelectedScanToken(List<_ScannedCvOption> options) {
    if (options.isEmpty) return null;
    if (_selectedScanToken != null &&
        options.any((opt) => opt.scanToken == _selectedScanToken)) {
      return _selectedScanToken;
    }
    return options.first.scanToken;
  }

  @override
  void dispose() {
    _companyCtrl.dispose();
    _roleCtrl.dispose();
    _jdCtrl.dispose();
    super.dispose();
  }

  Future<void> _handleCheckMatch(List<_ScannedCvOption> scannedOptions) async {
    final company = _companyCtrl.text.trim();
    final role = _roleCtrl.text.trim();
    final jdText = _jdCtrl.text.trim();

    if (company.isEmpty || role.isEmpty || jdText.isEmpty) {
      setState(() {
        _validationError = 'Enter company, role, and job description.';
      });
      return;
    }

    setState(() => _validationError = null);
    FocusScope.of(context).unfocus();

    final cvScan = ref.read(cvScanProvider);
    final selectedToken = _resolveSelectedScanToken(scannedOptions);
    final useInMemoryText = selectedToken == null ||
        (cvScan.scanToken != null && cvScan.scanToken == selectedToken);
    final cvText = useInMemoryText ? cvScan.extractedText : null;

    await ref.read(applicationProvider.notifier).matchJd(
          companyName: company,
          roleTitle: role,
          jdText: jdText,
          cvText: cvText,
          scanToken: selectedToken,
        );
  }

  Future<void> _handleSaveToTracker() async {
    final created =
        await ref.read(applicationProvider.notifier).saveCurrentMatch();
    if (!mounted || created == null) return;

    final didLevelUp = (await widget.onApplicationSaved?.call()) ?? false;
    if (!mounted) return;

    if (didLevelUp) {
      ScaffoldMessenger.of(context).clearSnackBars();
    } else {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Saved to Tracker (+40 XP)'),
          backgroundColor: AppColors.emerald,
          duration: Duration(seconds: 2),
        ),
      );
    }
  }

  Future<void> _handleCopyOutreach(String note) async {
    if (note.trim().isEmpty) return;
    await Clipboard.setData(ClipboardData(text: note));
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(
        content: Text('Outreach note copied'),
        duration: Duration(seconds: 2),
      ),
    );
  }

  Future<void> _confirmDeleteApplication(JobApplication app) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) {
        return AlertDialog(
          backgroundColor: AppColors.surface,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(16),
            side: const BorderSide(color: AppColors.border),
          ),
          title: Row(
            children: [
              const Icon(
                Icons.delete_outline_rounded,
                color: AppColors.crimson,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Text(
                  'Remove Application?',
                  style: AppTheme.display(
                    fontSize: 18,
                    fontWeight: FontWeight.w700,
                    color: AppColors.white,
                  ),
                ),
              ),
            ],
          ),
          content: Text(
            'Remove ${app.roleTitle} at ${app.companyName} from your tracker?',
            style: AppTheme.body(
              fontSize: 13.5,
              color: AppColors.textSecondary,
              height: 1.45,
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: Text(
                'Cancel',
                style: AppTheme.label(
                  color: AppColors.textMuted,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
            OutlinedButton(
              onPressed: () => Navigator.pop(ctx, true),
              style: OutlinedButton.styleFrom(
                foregroundColor: AppColors.crimson,
                side: const BorderSide(color: AppColors.crimson),
              ),
              child: const Text('Remove'),
            ),
          ],
        );
      },
    );

    if (confirmed != true || !mounted) return;
    final deleted =
        await ref.read(applicationProvider.notifier).deleteApplication(app.id);
    if (!mounted) return;
    if (deleted) {
      await widget.onApplicationChanged?.call();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Application removed'),
          duration: Duration(seconds: 2),
        ),
      );
    } else {
      final err =
          ref.read(applicationProvider).errorMessage ?? 'Could not remove application.';
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(err),
          backgroundColor: AppColors.crimson,
          duration: const Duration(seconds: 3),
        ),
      );
    }
  }

  Future<void> _handleStatusChange(
    JobApplication app,
    ApplicationStatus status,
  ) async {
    if (app.status == status) return;
    final ok = await ref
        .read(applicationProvider.notifier)
        .updateStatus(app.id, status);
    if (!mounted) return;
    if (ok) {
      await widget.onApplicationChanged?.call();
    } else {
      final err =
          ref.read(applicationProvider).errorMessage ?? 'Could not update status.';
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(err),
          backgroundColor: AppColors.crimson,
          duration: const Duration(seconds: 3),
        ),
      );
    }
  }

  Color _statusColor(ApplicationStatus status) {
    switch (status) {
      case ApplicationStatus.applied:
        return AppColors.textPrimary;
      case ApplicationStatus.hrInterview:
        return AppColors.amber;
      case ApplicationStatus.userInterview:
        return AppColors.terracottaBright;
      case ApplicationStatus.offer:
        return AppColors.emerald;
      case ApplicationStatus.rejected:
        return AppColors.crimson;
    }
  }

  @override
  Widget build(BuildContext context) {
    final appState = ref.watch(applicationProvider);
    final trackerLabel = appState.applications.isEmpty
        ? 'Tracker'
        : 'Tracker (${appState.applications.length})';

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('JD Matcher & Tracker'),
      ),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 760),
            child: Column(
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
                  child: _buildTabSwitcher(trackerLabel),
                ),
                Expanded(
                  child: _activeTab == 0
                      ? _buildMatchTab(appState)
                      : _buildTrackerTab(appState),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildTabSwitcher(String trackerLabel) {
    return Container(
      padding: const EdgeInsets.all(4),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(
        children: [
          Expanded(
            child: _buildSegmentButton(
              label: 'Match JD',
              isSelected: _activeTab == 0,
              onTap: () => setState(() => _activeTab = 0),
            ),
          ),
          const SizedBox(width: 4),
          Expanded(
            child: _buildSegmentButton(
              label: trackerLabel,
              isSelected: _activeTab == 1,
              onTap: () => setState(() => _activeTab = 1),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildSegmentButton({
    required String label,
    required bool isSelected,
    required VoidCallback onTap,
  }) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 8),
        decoration: BoxDecoration(
          color: isSelected ? AppColors.surfaceElevated : Colors.transparent,
          borderRadius: BorderRadius.circular(8),
        ),
        child: Center(
          child: Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: AppTheme.label(
              fontSize: 13,
              fontWeight: isSelected ? FontWeight.w700 : FontWeight.w500,
              color: isSelected ? AppColors.white : AppColors.textMuted,
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildMatchTab(ApplicationState appState) {
    final match = appState.currentMatch;
    final activeError = _validationError ?? appState.errorMessage;
    final profile = ref.watch(careerProvider);
    final cvScan = ref.watch(cvScanProvider);
    final scannedOptions = _buildScannedCvOptions(profile, cvScan);
    final selectedToken = _resolveSelectedScanToken(scannedOptions);

    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: AppColors.surface,
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: AppColors.border),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  'Compare CV to Role',
                  style: AppTheme.display(
                    fontSize: 18,
                    fontWeight: FontWeight.w700,
                    color: AppColors.white,
                  ),
                ),
                const SizedBox(height: 16),
                _buildScannedCvSelector(scannedOptions, selectedToken),
                const SizedBox(height: 12),
                TextField(
                  controller: _companyCtrl,
                  textInputAction: TextInputAction.next,
                  style: AppTheme.body(color: AppColors.white),
                  decoration: const InputDecoration(
                    labelText: 'Company Name',
                    hintText: 'e.g. Gojek',
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _roleCtrl,
                  textInputAction: TextInputAction.next,
                  style: AppTheme.body(color: AppColors.white),
                  decoration: const InputDecoration(
                    labelText: 'Role Title',
                    hintText: 'e.g. Backend Engineer',
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _jdCtrl,
                  minLines: 4,
                  maxLines: 8,
                  style: AppTheme.body(color: AppColors.white, height: 1.45),
                  decoration: const InputDecoration(
                    labelText: 'Job Description',
                    hintText: 'Paste role requirements here',
                    alignLabelWithHint: true,
                  ),
                ),
                if (activeError != null) ...[
                  const SizedBox(height: 12),
                  _buildInlineError(
                    activeError,
                    onDismiss: () {
                      setState(() => _validationError = null);
                      ref.read(applicationProvider.notifier).clearError();
                    },
                  ),
                ],
                const SizedBox(height: 16),
                if (match == null)
                  ElevatedButton(
                    onPressed: appState.isMatching
                        ? null
                        : () => _handleCheckMatch(scannedOptions),
                    child: appState.isMatching
                        ? Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              const SizedBox(
                                width: 16,
                                height: 16,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: AppColors.white,
                                ),
                              ),
                              const SizedBox(width: 8),
                              Text(
                                'Matching...',
                                style: AppTheme.body(
                                  color: AppColors.white,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                            ],
                          )
                        : const Text('Check Match'),
                  )
                else
                  Wrap(
                    spacing: 12,
                    runSpacing: 8,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      OutlinedButton(
                        onPressed: appState.isMatching
                            ? null
                            : () => _handleCheckMatch(scannedOptions),
                        child: Text(
                          appState.isMatching
                              ? 'Matching...'
                              : 'Re-check Match',
                        ),
                      ),
                      TextButton(
                        onPressed: appState.isMatching
                            ? null
                            : () {
                                setState(() => _validationError = null);
                                ref
                                    .read(applicationProvider.notifier)
                                    .clearMatch();
                              },
                        child: Text(
                          'Clear',
                          style: AppTheme.label(
                            color: AppColors.textMuted,
                            fontSize: 13,
                          ),
                        ),
                      ),
                    ],
                  ),
              ],
            ),
          ),
          if (match != null) ...[
            const SizedBox(height: 16),
            _buildMatchResultCard(match, appState),
          ],
        ],
      ),
    );
  }

  Widget _buildScannedCvSelector(
    List<_ScannedCvOption> options,
    String? selectedToken,
  ) {
    if (options.isEmpty) {
      return Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
        decoration: BoxDecoration(
          color: AppColors.surfaceElevated,
          borderRadius: BorderRadius.circular(12),
        ),
        child: Row(
          children: [
            const Icon(
              Icons.description_outlined,
              size: 18,
              color: AppColors.textMuted,
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                'No scanned CV yet. Scan one first for best match.',
                style: AppTheme.body(
                  fontSize: 12.5,
                  color: AppColors.textSecondary,
                ),
              ),
            ),
          ],
        ),
      );
    }

    return InputDecorator(
      decoration: const InputDecoration(
        labelText: 'Scanned CV',
        contentPadding: EdgeInsets.symmetric(horizontal: 16, vertical: 4),
      ),
      child: DropdownButtonHideUnderline(
        child: DropdownButton<String>(
          value: selectedToken,
          isExpanded: true,
          dropdownColor: AppColors.surfaceElevated,
          borderRadius: BorderRadius.circular(12),
          icon: const Icon(
            Icons.keyboard_arrow_down_rounded,
            color: AppColors.textMuted,
          ),
          selectedItemBuilder: (context) {
            return options.map((opt) {
              return Align(
                alignment: Alignment.centerLeft,
                child: _buildScannedCvOptionRow(opt, compact: true),
              );
            }).toList();
          },
          items: options.map((opt) {
            return DropdownMenuItem<String>(
              value: opt.scanToken,
              child: _buildScannedCvOptionRow(opt, compact: false),
            );
          }).toList(),
          onChanged: (value) {
            if (value == null || value == _selectedScanToken) return;
            setState(() => _selectedScanToken = value);
          },
        ),
      ),
    );
  }

  Widget _buildScannedCvOptionRow(
    _ScannedCvOption opt, {
    required bool compact,
  }) {
    final score = opt.overallScore;
    return Row(
      children: [
        const Icon(
          Icons.description_outlined,
          size: 16,
          color: AppColors.terracottaBright,
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            compact ? opt.fileName : '${opt.fileName} · ${opt.dateLabel}',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: AppTheme.body(
              fontSize: 13.5,
              fontWeight: FontWeight.w600,
              color: AppColors.white,
            ),
          ),
        ),
        if (score != null) ...[
          const SizedBox(width: 8),
          Text(
            '$score/100',
            style: AppTheme.numeric(
              fontSize: 12,
              fontWeight: FontWeight.w700,
              color: AppColors.getScoreColor(score),
            ),
          ),
        ],
      ],
    );
  }

  Widget _buildMatchResultCard(JdMatchResult match, ApplicationState appState) {
    final scoreColor = AppColors.getScoreColor(match.matchScore);
    final missingTone =
        match.matchScore < 40 ? AppColors.crimson : AppColors.amber;

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      match.roleTitle,
                      style: AppTheme.display(
                        fontSize: 18,
                        fontWeight: FontWeight.w700,
                        color: AppColors.white,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      match.companyName,
                      style: AppTheme.body(
                        fontSize: 13.5,
                        color: AppColors.textSecondary,
                      ),
                    ),
                    if (match.matchedCvName != null &&
                        match.matchedCvName!.isNotEmpty) ...[
                      const SizedBox(height: 4),
                      Text(
                        'Matched with ${match.matchedCvName}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppTheme.label(
                          fontSize: 11.5,
                          color: AppColors.textMuted,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                    ] else if (match.usedLatestScanFallback) ...[
                      const SizedBox(height: 4),
                      Text(
                        'Matched using latest saved CV',
                        style: AppTheme.label(
                          fontSize: 11.5,
                          color: AppColors.textMuted,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(width: 12),
              Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Text(
                    '${match.matchScore}%',
                    style: AppTheme.numeric(
                      fontSize: 28,
                      fontWeight: FontWeight.w800,
                      color: scoreColor,
                      height: 1.0,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Match Score',
                    style: AppTheme.label(
                      fontSize: 11,
                      color: AppColors.textMuted,
                    ),
                  ),
                ],
              ),
            ],
          ),
          const SizedBox(height: 12),
          ClipRRect(
            borderRadius: BorderRadius.circular(999),
            child: LinearProgressIndicator(
              value: match.matchScore / 100.0,
              minHeight: 8,
              backgroundColor: AppColors.surfaceElevated,
              valueColor: AlwaysStoppedAnimation<Color>(scoreColor),
            ),
          ),
          const Divider(color: AppColors.border, height: 32),
          _buildKeywordSection(
            title: 'Matched Keywords (${match.matchedKeywords.length})',
            keywords: match.matchedKeywords,
            toneColor: AppColors.emerald,
            emptyText: 'No direct keyword matches yet.',
          ),
          const SizedBox(height: 16),
          _buildKeywordSection(
            title: 'Missing Keywords (${match.missingKeywords.length})',
            keywords: match.missingKeywords,
            toneColor: missingTone,
            emptyText: 'All key terms covered.',
          ),
          if (match.tailoringTips.isNotEmpty) ...[
            const Divider(color: AppColors.border, height: 32),
            _buildTailoringTipsSection(match.tailoringTips),
          ],
          if (match.outreachNote.trim().isNotEmpty) ...[
            const Divider(color: AppColors.border, height: 24),
            Row(
              children: [
                Expanded(
                  child: Text(
                    'Outreach Note',
                    style: AppTheme.label(
                      fontSize: 13,
                      fontWeight: FontWeight.w700,
                      color: AppColors.white,
                    ),
                  ),
                ),
                TextButton.icon(
                  onPressed: () => _handleCopyOutreach(match.outreachNote),
                  icon: const Icon(Icons.copy_rounded, size: 16),
                  label: const Text('Copy'),
                  style: TextButton.styleFrom(
                    foregroundColor: AppColors.textPrimary,
                    padding: const EdgeInsets.symmetric(
                      horizontal: 12,
                      vertical: 8,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: AppColors.surfaceElevated,
                borderRadius: BorderRadius.circular(12),
              ),
              child: Text(
                match.outreachNote,
                style: AppTheme.body(
                  fontSize: 13.5,
                  color: AppColors.textPrimary,
                  height: 1.5,
                ),
              ),
            ),
          ],
          const SizedBox(height: 24),
          if (!appState.savedCurrentMatch)
            ElevatedButton(
              onPressed: appState.isSaving ? null : _handleSaveToTracker,
              child: appState.isSaving
                  ? Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: AppColors.white,
                          ),
                        ),
                        const SizedBox(width: 8),
                        Text(
                          'Saving...',
                          style: AppTheme.body(
                            color: AppColors.white,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ],
                    )
                  : const Text('Save to Tracker (+40 XP)'),
            )
          else
            Wrap(
              spacing: 12,
              runSpacing: 8,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                OutlinedButton.icon(
                  onPressed: null,
                  icon: const Icon(
                    Icons.check_circle_outline_rounded,
                    size: 18,
                    color: AppColors.emerald,
                  ),
                  label: Text(
                    'Saved to Tracker',
                    style: AppTheme.label(
                      color: AppColors.emerald,
                      fontSize: 13,
                    ),
                  ),
                ),
                OutlinedButton(
                  onPressed: () => setState(() => _activeTab = 1),
                  child: const Text('Open Tracker'),
                ),
              ],
            ),
        ],
      ),
    );
  }

  Widget _buildKeywordSection({
    required String title,
    required List<String> keywords,
    required Color toneColor,
    required String emptyText,
  }) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          title,
          style: AppTheme.label(
            fontSize: 13,
            fontWeight: FontWeight.w700,
            color: AppColors.white,
          ),
        ),
        const SizedBox(height: 8),
        if (keywords.isEmpty)
          Text(
            emptyText,
            style: AppTheme.body(
              fontSize: 13,
              color: AppColors.textMuted,
            ),
          )
        else
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: keywords
                .map(
                  (kw) => Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 12,
                      vertical: 4,
                    ),
                    decoration: BoxDecoration(
                      color: toneColor.withValues(alpha: 0.14),
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: Text(
                      kw,
                      style: AppTheme.label(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                        color: toneColor,
                      ),
                    ),
                  ),
                )
                .toList(),
          ),
      ],
    );
  }

  Widget _buildInlineError(String message, {VoidCallback? onDismiss}) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: AppColors.crimson.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Row(
        children: [
          const Icon(
            Icons.error_outline_rounded,
            color: AppColors.crimson,
            size: 18,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              message,
              style: AppTheme.body(
                fontSize: 13,
                color: AppColors.textPrimary,
              ),
            ),
          ),
          if (onDismiss != null)
            IconButton(
              onPressed: onDismiss,
              icon: const Icon(Icons.close_rounded, size: 18),
              color: AppColors.textMuted,
              constraints: const BoxConstraints(),
              padding: const EdgeInsets.all(4),
            ),
        ],
      ),
    );
  }

  Widget _buildTrackerTab(ApplicationState appState) {
    if (appState.isLoadingList && appState.applications.isEmpty) {
      return const Center(
        child: CircularProgressIndicator(
          color: AppColors.terracotta,
        ),
      );
    }

    if (appState.errorMessage != null && appState.applications.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Container(
            padding: const EdgeInsets.all(24),
            decoration: BoxDecoration(
              color: AppColors.surface,
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: AppColors.border),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(
                  Icons.cloud_off_rounded,
                  color: AppColors.crimson,
                  size: 32,
                ),
                const SizedBox(height: 12),
                Text(
                  appState.errorMessage!,
                  textAlign: TextAlign.center,
                  style: AppTheme.body(
                    color: AppColors.textSecondary,
                    height: 1.45,
                  ),
                ),
                const SizedBox(height: 16),
                OutlinedButton(
                  onPressed: () =>
                      ref.read(applicationProvider.notifier).loadApplications(),
                  child: const Text('Retry'),
                ),
              ],
            ),
          ),
        ),
      );
    }

    if (appState.applications.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Container(
            padding: const EdgeInsets.all(24),
            decoration: BoxDecoration(
              color: AppColors.surface,
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: AppColors.border),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(
                  Icons.work_outline_rounded,
                  color: AppColors.textMuted,
                  size: 32,
                ),
                const SizedBox(height: 12),
                Text(
                  'No tracked applications yet. Match a JD first.',
                  textAlign: TextAlign.center,
                  style: AppTheme.body(
                    color: AppColors.textSecondary,
                  ),
                ),
                const SizedBox(height: 16),
                OutlinedButton(
                  onPressed: () => setState(() => _activeTab = 0),
                  child: const Text('Match JD'),
                ),
              ],
            ),
          ),
        ),
      );
    }

    return RefreshIndicator(
      color: AppColors.terracotta,
      backgroundColor: AppColors.surface,
      onRefresh: () => ref.read(applicationProvider.notifier).loadApplications(),
      child: ListView.separated(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
        itemCount: appState.applications.length,
        separatorBuilder: (_, __) => const SizedBox(height: 16),
        itemBuilder: (context, index) {
          final app = appState.applications[index];
          return _buildApplicationCard(
            app: app,
            isUpdating: appState.updatingIds.contains(app.id),
          );
        },
      ),
    );
  }

  Widget _buildApplicationCard({
    required JobApplication app,
    required bool isUpdating,
  }) {
    final scoreColor = AppColors.getScoreColor(app.matchScore);
    final isExpanded = _expandedAppIds.contains(app.id);
    final missingTone =
        app.matchScore < 40 ? AppColors.crimson : AppColors.amber;

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      app.roleTitle,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: AppTheme.display(
                        fontSize: 16,
                        fontWeight: FontWeight.w700,
                        color: AppColors.white,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      '${app.companyName} · ${app.dateLabel}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTheme.body(
                        fontSize: 13,
                        color: AppColors.textSecondary,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 12,
                  vertical: 4,
                ),
                decoration: BoxDecoration(
                  color: scoreColor.withValues(alpha: 0.14),
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(
                  '${app.matchScore}%',
                  style: AppTheme.numeric(
                    fontSize: 13,
                    fontWeight: FontWeight.w700,
                    color: scoreColor,
                  ),
                ),
              ),
              const SizedBox(width: 4),
              IconButton(
                onPressed:
                    isUpdating ? null : () => _confirmDeleteApplication(app),
                icon: const Icon(Icons.delete_outline_rounded, size: 20),
                color: AppColors.textMuted,
                tooltip: 'Delete',
                constraints: const BoxConstraints(),
                padding: const EdgeInsets.all(8),
              ),
            ],
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: ApplicationStatus.values.map((status) {
              final selected = app.status == status;
              final tone = _statusColor(status);
              return InkWell(
                onTap: isUpdating
                    ? null
                    : () => _handleStatusChange(app, status),
                borderRadius: BorderRadius.circular(999),
                child: Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 8,
                  ),
                  decoration: BoxDecoration(
                    color: selected
                        ? tone.withValues(alpha: 0.18)
                        : AppColors.surfaceElevated,
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Text(
                    status.shortLabel,
                    style: AppTheme.label(
                      fontSize: 12,
                      fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
                      color: selected ? tone : AppColors.textSecondary,
                    ),
                  ),
                ),
              );
            }).toList(),
          ),
          const SizedBox(height: 12),
          InkWell(
            onTap: () {
              setState(() {
                if (isExpanded) {
                  _expandedAppIds.remove(app.id);
                } else {
                  _expandedAppIds.add(app.id);
                }
              });
            },
            borderRadius: BorderRadius.circular(8),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      '${app.matchedKeywords.length} matched · ${app.missingKeywords.length} missing',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTheme.label(
                        fontSize: 12,
                        color: AppColors.textMuted,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Icon(
                    isExpanded
                        ? Icons.expand_less_rounded
                        : Icons.expand_more_rounded,
                    size: 20,
                    color: AppColors.textMuted,
                  ),
                ],
              ),
            ),
          ),
          if (isExpanded) ...[
            const Divider(color: AppColors.border, height: 24),
            _buildKeywordSection(
              title: 'Matched Keywords',
              keywords: app.matchedKeywords,
              toneColor: AppColors.emerald,
              emptyText: 'No direct keyword matches recorded.',
            ),
            const SizedBox(height: 16),
            _buildKeywordSection(
              title: 'Missing Keywords',
              keywords: app.missingKeywords,
              toneColor: missingTone,
              emptyText: 'All key terms covered.',
            ),
            if (app.tailoringTips.isNotEmpty) ...[
              const SizedBox(height: 16),
              _buildTailoringTipsSection(
                app.tailoringTips,
                fontSize: 13,
                bottomGap: 8,
              ),
            ],
          ],
        ],
      ),
    );
  }

  Widget _buildTailoringTipsSection(
    List<String> tips, {
    double fontSize = 13.5,
    double bottomGap = 12,
  }) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'Tailoring Tips',
          style: AppTheme.label(
            fontSize: 13,
            fontWeight: FontWeight.w700,
            color: AppColors.white,
          ),
        ),
        const SizedBox(height: 12),
        ...tips.map(
          (tip) => Padding(
            padding: EdgeInsets.only(bottom: bottomGap),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  margin: const EdgeInsets.only(top: 8),
                  width: 4,
                  height: 4,
                  decoration: const BoxDecoration(
                    color: AppColors.terracottaBright,
                    shape: BoxShape.circle,
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: PlaceholderRichText(
                    text: tip,
                    fontSize: fontSize,
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _ScannedCvOption {
  final String scanToken;
  final String fileName;
  final int? overallScore;
  final String dateLabel;

  const _ScannedCvOption({
    required this.scanToken,
    required this.fileName,
    this.overallScore,
    required this.dateLabel,
  });
}
