import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/career_icons.dart';
import '../../core/utils/docx_generator.dart';
import '../../models/career_companion_model.dart';
import '../../models/cv_analysis_model.dart';
import '../../providers/career_provider.dart';
import '../../providers/cv_provider.dart';
import '../../widgets/career_icon_badge.dart';
import '../../widgets/placeholder_rich_text.dart';

class WinsScreen extends ConsumerStatefulWidget {
  const WinsScreen({super.key});

  @override
  ConsumerState<WinsScreen> createState() => _WinsScreenState();
}

class _WinsScreenState extends ConsumerState<WinsScreen> {
  final _titleCtrl = TextEditingController();
  final _impactCtrl = TextEditingController();
  SkillBranch _selectedBranch = SkillBranch.technical;
  String _selectedLang = 'auto'; // 'auto', 'en', 'id'
  bool _isSavingWin = false;
  bool _isMergingCv = false;
  final Set<String> _selectedWinIds = {};
  String? _selectedScanToken;
  String? _lastMergedFileName;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      if (ref.read(careerProvider).scoreHistory.isEmpty) {
        ref.read(careerProvider.notifier).syncFromBackend();
      }
    });
  }

  List<_WinTargetCvOption> _buildTargetCvOptions(
    UserCareerProfile profile,
    CvScanState scanState,
  ) {
    final options = <_WinTargetCvOption>[];
    final seenTokens = <String>{};

    final activeToken = scanState.scanToken?.trim();
    if (activeToken != null &&
        activeToken.isNotEmpty &&
        !profile.scoreHistory.any((s) => s.scanToken == activeToken)) {
      seenTokens.add(activeToken);
      options.add(
        _WinTargetCvOption(
          scanToken: activeToken,
          fileName: scanState.fileName?.trim().isNotEmpty == true
              ? scanState.fileName!.trim()
              : 'Scanned CV.pdf',
          overallScore: scanState.analysisResult?.overallScore,
          dateLabel: 'Latest',
        ),
      );
    }

    for (final point in profile.scoreHistory.reversed) {
      final token = point.scanToken.trim();
      if (token.isEmpty || seenTokens.contains(token)) continue;
      seenTokens.add(token);
      options.add(
        _WinTargetCvOption(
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

  String? _resolveSelectedScanToken(List<_WinTargetCvOption> options) {
    if (options.isEmpty) return null;
    if (_selectedScanToken != null &&
        options.any((opt) => opt.scanToken == _selectedScanToken)) {
      return _selectedScanToken;
    }
    return options.first.scanToken;
  }

  static String _shortBranchLabel(SkillBranch branch) {
    switch (branch) {
      case SkillBranch.technical:
        return 'Delivery';
      case SkillBranch.architecture:
        return 'Quality';
      case SkillBranch.leadership:
        return 'Leadership';
      case SkillBranch.globalOps:
        return 'Metrics';
    }
  }

  @override
  void dispose() {
    _titleCtrl.dispose();
    _impactCtrl.dispose();
    super.dispose();
  }

  Future<void> _handleSaveWin() async {
    final title = _titleCtrl.text.trim();
    if (title.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Please enter what you accomplished.'),
          backgroundColor: AppColors.crimson,
        ),
      );
      return;
    }

    setState(() => _isSavingWin = true);
    try {
      final created = await ref.read(careerProvider.notifier).addWorkWin(
            title: title,
            impactMetric: _impactCtrl.text.trim(),
            branch: _selectedBranch,
            language: _selectedLang == 'auto' ? null : _selectedLang,
          );
      _titleCtrl.clear();
      _impactCtrl.clear();
      if (created != null) {
        setState(() {
          _selectedWinIds.add(created.id);
        });
      }
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('STAR bullet saved to your wins.'),
          backgroundColor: AppColors.emerald,
          duration: Duration(seconds: 2),
        ),
      );
    } finally {
      if (mounted) setState(() => _isSavingWin = false);
    }
  }

  Future<void> _handleMergeIntoCv(List<_WinTargetCvOption> targetOptions) async {
    final profile = ref.read(careerProvider);
    final scanState = ref.read(cvScanProvider);
    final idsToMerge = _selectedWinIds.isNotEmpty
        ? _selectedWinIds.toList()
        : profile.workWins.take(3).map((w) => w.id).toList();

    if (idsToMerge.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Log or select at least 1 win to merge into your CV.'),
          backgroundColor: AppColors.crimson,
        ),
      );
      return;
    }

    final selectedToken = _resolveSelectedScanToken(targetOptions);
    _WinTargetCvOption? selectedOption;
    if (selectedToken != null) {
      for (final opt in targetOptions) {
        if (opt.scanToken == selectedToken) {
          selectedOption = opt;
          break;
        }
      }
    }
    final matchesActiveScannerCv = selectedToken == null ||
        (scanState.scanToken != null && scanState.scanToken == selectedToken);

    setState(() => _isMergingCv = true);
    try {
      final mergedCv =
          await ref.read(careerProvider.notifier).mergeWinsIntoLivingCv(
                winIds: idsToMerge,
                currentScannerCv:
                    matchesActiveScannerCv ? scanState.rewrittenCv : null,
                scanToken: selectedToken,
                useLatestMergedFallback: selectedToken == null,
              );
      ref.read(cvScanProvider.notifier).updateRewrittenCvFromWins(mergedCv);

      if (!mounted) return;
      setState(() {
        _lastMergedFileName = selectedOption?.fileName;
      });
      final targetLabel = selectedOption?.fileName ?? 'your Living CV';
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            'Merged ${idsToMerge.length} STAR bullet(s) into $targetLabel.',
          ),
          backgroundColor: AppColors.emerald,
        ),
      );
    } finally {
      if (mounted) setState(() => _isMergingCv = false);
    }
  }

  Future<void> _handleExportDocx(ImprovedCV cv) async {
    try {
      await DocxCvGenerator.exportAndDownloadDocx(cv);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            cv.isIndonesian
                ? 'Word CV (.docx) terbaru (${cv.name}) berhasil disimpan ke perangkat Anda!'
                : 'Updated Living CV (.docx) (${cv.name}) saved to your device!',
          ),
          backgroundColor: AppColors.emerald,
        ),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('Failed to export DOCX: $e'),
          backgroundColor: AppColors.crimson,
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final profile = ref.watch(careerProvider);
    final scanState = ref.watch(cvScanProvider);
    final wins = profile.workWins;
    final activeLivingCv = profile.latestMergedCv ?? scanState.rewrittenCv;
    final targetCvOptions = _buildTargetCvOptions(profile, scanState);
    final selectedScanToken = _resolveSelectedScanToken(targetCvOptions);

    return Material(
      color: AppColors.background,
      child: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              // 1. Crisp Header & Logged Wins Counter
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
                  Expanded(
                    child: Text(
                      'Work Wins',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTheme.display(
                        fontSize: 24,
                        fontWeight: FontWeight.w800,
                        color: AppColors.white,
                      ),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 12,
                      vertical: 4,
                    ),
                    decoration: BoxDecoration(
                      color: AppColors.surfaceElevated,
                      borderRadius: BorderRadius.circular(999),
                      border: Border.all(color: AppColors.border),
                    ),
                    child: Text(
                      '${wins.length} Logged',
                      style: AppTheme.numeric(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                        color: AppColors.accentGoldBright,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 4),
              Text(
                'Turn work achievements into CV bullets.',
                style: AppTheme.body(
                  fontSize: 13,
                  color: AppColors.textSecondary,
                ),
              ),
              const SizedBox(height: 16),

              // 2. Log Win Form Card
              Container(
                padding: const EdgeInsets.all(16),
                decoration: BoxDecoration(
                  color: AppColors.surface,
                  borderRadius: BorderRadius.circular(16),
                  border: Border.all(color: AppColors.border),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    SizedBox(
                      width: double.infinity,
                      child: Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        alignment: WrapAlignment.spaceBetween,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          Text(
                            'New Win',
                            style: AppTheme.display(
                              fontSize: 16,
                              fontWeight: FontWeight.w700,
                              color: AppColors.white,
                            ),
                          ),
                          // Language pill selector
                          Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              _LangPill(
                                label: 'Auto',
                                selected: _selectedLang == 'auto',
                                onTap: () =>
                                    setState(() => _selectedLang = 'auto'),
                              ),
                              const SizedBox(width: 4),
                              _LangPill(
                                label: 'EN',
                                selected: _selectedLang == 'en',
                                onTap: () =>
                                    setState(() => _selectedLang = 'en'),
                              ),
                              const SizedBox(width: 4),
                              _LangPill(
                                label: 'ID',
                                selected: _selectedLang == 'id',
                                onTap: () =>
                                    setState(() => _selectedLang = 'id'),
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 16),
                    TextField(
                      controller: _titleCtrl,
                      style: AppTheme.body(
                        color: AppColors.white,
                        fontSize: 13.5,
                      ),
                      decoration: const InputDecoration(
                        labelText: 'Achievement',
                        hintText: 'What did you accomplish?',
                      ),
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: _impactCtrl,
                      style: AppTheme.body(
                        color: AppColors.white,
                        fontSize: 13.5,
                      ),
                      decoration: const InputDecoration(
                        labelText: 'Impact (optional)',
                        hintText: 'Numbers or impact (optional)',
                      ),
                    ),
                    const SizedBox(height: 16),
                    Text(
                      'Category',
                      style: AppTheme.label(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                        color: AppColors.textSecondary,
                        letterSpacing: 0.1,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: SkillBranch.values.map((branch) {
                        final isSel = branch == _selectedBranch;
                        return ChoiceChip(
                          label: Text(_shortBranchLabel(branch)),
                          selected: isSel,
                          showCheckmark: false,
                          onSelected: (_) =>
                              setState(() => _selectedBranch = branch),
                          selectedColor:
                              AppColors.terracotta.withValues(alpha: 0.22),
                          backgroundColor: AppColors.surfaceElevated,
                          side: BorderSide(
                            color: isSel
                                ? AppColors.terracotta
                                : AppColors.border,
                          ),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(999),
                          ),
                          labelStyle: AppTheme.label(
                            fontSize: 12,
                            fontWeight: FontWeight.w600,
                            color: isSel
                                ? AppColors.terracottaBright
                                : AppColors.textSecondary,
                          ),
                        );
                      }).toList(),
                    ),
                    const SizedBox(height: 16),
                    SizedBox(
                      width: double.infinity,
                      height: 48,
                      child: ElevatedButton(
                        onPressed: _isSavingWin ? null : _handleSaveWin,
                        style: ElevatedButton.styleFrom(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 16,
                            vertical: 12,
                          ),
                        ),
                        child: _isSavingWin
                            ? const SizedBox(
                                width: 16,
                                height: 16,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: AppColors.white,
                                ),
                              )
                            : Text(
                                'Save STAR Win',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: AppTheme.label(
                                  fontSize: 14.5,
                                  fontWeight: FontWeight.w700,
                                  color: AppColors.white,
                                ),
                              ),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 24),

              // 3. Saved Wins List + "Add to my CV" Secondary Action
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Text(
                      'Saved Wins',
                      style: AppTheme.display(
                        fontSize: 17,
                        fontWeight: FontWeight.w700,
                        color: AppColors.white,
                      ),
                    ),
                  ),
                  if (wins.isNotEmpty) ...[
                    const SizedBox(width: 8),
                    TextButton(
                      onPressed: () {
                        setState(() {
                          if (_selectedWinIds.length == wins.length) {
                            _selectedWinIds.clear();
                          } else {
                            _selectedWinIds
                              ..clear()
                              ..addAll(wins.map((w) => w.id));
                          }
                        });
                      },
                      child: Text(
                        _selectedWinIds.length == wins.length
                            ? 'Clear'
                            : 'Select All (${wins.length})',
                        style: AppTheme.numeric(
                          fontSize: 12.5,
                          fontWeight: FontWeight.w600,
                          color: AppColors.terracottaBright,
                        ),
                      ),
                    ),
                  ],
                ],
              ),
              const SizedBox(height: 12),

              // Always-visible Target Scanned CV selector for Living CV merge
              _buildTargetCvSelector(targetCvOptions, selectedScanToken),
              const SizedBox(height: 12),

              if (wins.isEmpty)
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(
                    horizontal: 16,
                    vertical: 24,
                  ),
                  decoration: BoxDecoration(
                    color: AppColors.surface,
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(color: AppColors.border),
                  ),
                  child: Text(
                    'No wins yet. Log your first achievement above.',
                    textAlign: TextAlign.center,
                    style: AppTheme.body(
                      fontSize: 12.5,
                      color: AppColors.textSecondary,
                    ),
                  ),
                )
              else ...[
                ...wins.map((win) {
                  final isSelected = _selectedWinIds.contains(win.id);
                  final accent = CareerIcons.forBranchAccent(win.branch);

                  return Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: Material(
                      color: AppColors.surface,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(16),
                        side: BorderSide(
                          color: isSelected
                              ? AppColors.terracotta
                              : win.isMerged
                                  ? AppColors.emerald.withValues(alpha: 0.45)
                                  : AppColors.border,
                          width: isSelected ? 1.5 : 1,
                        ),
                      ),
                      clipBehavior: Clip.antiAlias,
                      child: InkWell(
                        onTap: () {
                          setState(() {
                            if (isSelected) {
                              _selectedWinIds.remove(win.id);
                            } else {
                              _selectedWinIds.add(win.id);
                            }
                          });
                        },
                        child: Padding(
                          padding: const EdgeInsets.all(16),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Padding(
                                    padding: const EdgeInsets.only(top: 8),
                                    child: Icon(
                                      isSelected
                                          ? Icons.check_box_rounded
                                          : Icons
                                              .check_box_outline_blank_rounded,
                                      color: isSelected
                                          ? AppColors.terracottaBright
                                          : AppColors.textMuted,
                                      size: 20,
                                    ),
                                  ),
                                  const SizedBox(width: 12),
                                  CareerIconBadge(
                                    icon: CareerIcons.forBranch(win.branch),
                                    accentColor: accent,
                                    size: 40,
                                    radius: 12,
                                    iconSize: 20,
                                  ),
                                  const SizedBox(width: 12),
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        Text(
                                          win.title,
                                          style: AppTheme.body(
                                            fontSize: 13.5,
                                            fontWeight: FontWeight.w700,
                                            color: AppColors.white,
                                          ),
                                        ),
                                        const SizedBox(height: 4),
                                        Text(
                                          '${_shortBranchLabel(win.branch)} · ${win.dateLabel}',
                                          style: AppTheme.numeric(
                                            fontSize: 11.5,
                                            fontWeight: FontWeight.w500,
                                            color: AppColors.textMuted,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  IconButton(
                                    tooltip: 'Copy STAR bullet',
                                    constraints: const BoxConstraints(),
                                    padding: const EdgeInsets.all(8),
                                    onPressed: () {
                                      Clipboard.setData(
                                        ClipboardData(text: win.toStarBullet()),
                                      );
                                      ScaffoldMessenger.of(context)
                                          .showSnackBar(
                                        const SnackBar(
                                          content: Text(
                                            'STAR bullet copied to clipboard!',
                                          ),
                                          backgroundColor: AppColors.emerald,
                                          duration: Duration(seconds: 1),
                                        ),
                                      );
                                    },
                                    icon: const Icon(
                                      Icons.copy_rounded,
                                      size: 16,
                                      color: AppColors.textSecondary,
                                    ),
                                  ),
                                ],
                              ),
                              const Divider(
                                color: AppColors.border,
                                height: 24,
                              ),
                              SizedBox(
                                width: double.infinity,
                                child: Wrap(
                                  spacing: 8,
                                  runSpacing: 4,
                                  alignment: WrapAlignment.spaceBetween,
                                  crossAxisAlignment: WrapCrossAlignment.center,
                                  children: [
                                    Text(
                                      win.language == 'id'
                                          ? 'Poin STAR'
                                          : 'STAR Bullet',
                                      style: AppTheme.label(
                                        fontSize: 11.5,
                                        fontWeight: FontWeight.w600,
                                        color: AppColors.terracottaBright,
                                        letterSpacing: 0.1,
                                      ),
                                    ),
                                    if (win.isMerged)
                                      Row(
                                        mainAxisSize: MainAxisSize.min,
                                        children: [
                                          const Icon(
                                            Icons.check_circle_rounded,
                                            size: 12,
                                            color: AppColors.emerald,
                                          ),
                                          const SizedBox(width: 4),
                                          Text(
                                            'In CV',
                                            style: AppTheme.label(
                                              fontSize: 11.5,
                                              fontWeight: FontWeight.w600,
                                              color: AppColors.emerald,
                                              letterSpacing: 0.1,
                                            ),
                                          ),
                                        ],
                                      ),
                                  ],
                                ),
                              ),
                              const SizedBox(height: 8),
                              PlaceholderRichText(
                                text: '• ${win.toStarBullet()}',
                                baseStyle: AppTheme.body(
                                  fontSize: 12.5,
                                  color: AppColors.white,
                                  height: 1.45,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  );
                }),
                const SizedBox(height: 8),

                // Secondary Merge Action Button (preserves single Terracotta CTA rule)
                SizedBox(
                  width: double.infinity,
                  height: 48,
                  child: OutlinedButton.icon(
                    onPressed: _isMergingCv
                        ? null
                        : () => _handleMergeIntoCv(targetCvOptions),
                    style: OutlinedButton.styleFrom(
                      backgroundColor: AppColors.surfaceElevated,
                      foregroundColor: AppColors.white,
                      padding: const EdgeInsets.symmetric(
                        horizontal: 16,
                        vertical: 12,
                      ),
                      side: const BorderSide(
                        color: AppColors.terracotta,
                        width: 1.5,
                      ),
                      shape: const StadiumBorder(),
                    ),
                    icon: _isMergingCv
                        ? const SizedBox(
                            width: 16,
                            height: 16,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: AppColors.terracottaBright,
                            ),
                          )
                        : const Icon(
                            Icons.post_add_rounded,
                            size: 20,
                            color: AppColors.terracottaBright,
                          ),
                    label: Text(
                      _selectedWinIds.isNotEmpty
                          ? 'Add Selected to My CV (${_selectedWinIds.length})'
                          : 'Add Recent Wins to My CV',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTheme.numeric(
                        fontSize: 13.5,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                ),
              ],

              // 4. Living CV Preview & 1-Tap DOCX Export Card
              if (activeLivingCv != null) ...[
                const SizedBox(height: 24),
                Container(
                  padding: const EdgeInsets.all(16),
                  decoration: BoxDecoration(
                    color: AppColors.surface,
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(
                      color: AppColors.emerald.withValues(alpha: 0.45),
                    ),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          const Icon(
                            Icons.verified_rounded,
                            color: AppColors.emerald,
                            size: 20,
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              activeLivingCv.isIndonesian
                                  ? 'Dokumen CV Hidup Anda (Siap Unduh DOCX)'
                                  : 'Your Living CV (Updated & DOCX-Ready)',
                              style: AppTheme.display(
                                fontSize: 16,
                                fontWeight: FontWeight.w700,
                                color: AppColors.white,
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),
                      Text(
                        _lastMergedFileName != null &&
                                _lastMergedFileName!.isNotEmpty
                            ? '${activeLivingCv.name} · ${activeLivingCv.title} · $_lastMergedFileName'
                            : '${activeLivingCv.name} · ${activeLivingCv.title}',
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: AppTheme.body(
                          fontSize: 12.5,
                          fontWeight: FontWeight.w600,
                          color: AppColors.textSecondary,
                        ),
                      ),
                      if (activeLivingCv.sections.isNotEmpty) ...[
                        const Divider(
                          color: AppColors.border,
                          height: 24,
                        ),
                        Builder(
                          builder: (context) {
                            final previewSection =
                                activeLivingCv.sections.firstWhere(
                              (s) => s.type == 'experience',
                              orElse: () => activeLivingCv.sections.first,
                            );
                            return Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  previewSection.heading,
                                  style: AppTheme.label(
                                    fontSize: 12,
                                    fontWeight: FontWeight.w700,
                                    color: AppColors.terracottaBright,
                                    letterSpacing: 0.15,
                                  ),
                                ),
                                const SizedBox(height: 8),
                                ...previewSection.bullets.take(4).map((b) {
                                  return Padding(
                                    padding: const EdgeInsets.only(bottom: 8),
                                    child: PlaceholderRichText(
                                      text: '• $b',
                                      baseStyle: AppTheme.body(
                                        fontSize: 12,
                                        color: AppColors.white,
                                        height: 1.45,
                                      ),
                                    ),
                                  );
                                }),
                              ],
                            );
                          },
                        ),
                      ],
                      const SizedBox(height: 16),
                      SizedBox(
                        width: double.infinity,
                        height: 48,
                        child: OutlinedButton.icon(
                          onPressed: () => _handleExportDocx(activeLivingCv),
                          style: OutlinedButton.styleFrom(
                            backgroundColor:
                                AppColors.emerald.withValues(alpha: 0.14),
                            foregroundColor: AppColors.emerald,
                            padding: const EdgeInsets.symmetric(
                              horizontal: 16,
                              vertical: 12,
                            ),
                            side: const BorderSide(
                              color: AppColors.emerald,
                              width: 1.5,
                            ),
                            shape: const StadiumBorder(),
                          ),
                          icon: const Icon(
                            Icons.download_rounded,
                            size: 20,
                          ),
                          label: Text(
                            activeLivingCv.isIndonesian
                                ? 'Simpan Word CV Terbaru (.docx)'
                                : 'Download Updated Word CV (.docx)',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppTheme.label(
                              fontSize: 13.5,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
  Widget _buildTargetCvSelector(
    List<_WinTargetCvOption> options,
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
                'No scanned CV yet. A new CV draft will be created.',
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
        labelText: 'Target Scanned CV',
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
                child: _buildTargetCvOptionRow(opt, compact: true),
              );
            }).toList();
          },
          items: options.map((opt) {
            return DropdownMenuItem<String>(
              value: opt.scanToken,
              child: _buildTargetCvOptionRow(opt, compact: false),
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

  Widget _buildTargetCvOptionRow(
    _WinTargetCvOption opt, {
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
}

class _WinTargetCvOption {
  final String scanToken;
  final String fileName;
  final int? overallScore;
  final String dateLabel;

  const _WinTargetCvOption({
    required this.scanToken,
    required this.fileName,
    this.overallScore,
    required this.dateLabel,
  });
}

class _LangPill extends StatelessWidget {
  final String label;
  final bool selected;
  final VoidCallback onTap;

  const _LangPill({
    required this.label,
    required this.selected,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
        decoration: BoxDecoration(
          color: selected
              ? AppColors.terracotta.withValues(alpha: 0.22)
              : AppColors.surfaceElevated,
          borderRadius: BorderRadius.circular(999),
          border: Border.all(
            color: selected ? AppColors.terracotta : AppColors.border,
          ),
        ),
        child: Text(
          label,
          style: AppTheme.label(
            fontSize: 11.5,
            fontWeight: FontWeight.w600,
            color: selected
                ? AppColors.terracottaBright
                : AppColors.textSecondary,
          ),
        ),
      ),
    );
  }
}

