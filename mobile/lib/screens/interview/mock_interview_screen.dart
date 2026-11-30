import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_theme.dart';
import '../../models/interview_model.dart';
import '../../providers/career_provider.dart';
import '../../providers/cv_provider.dart';
import '../../providers/interview_provider.dart';
import '../../widgets/placeholder_rich_text.dart';

class MockInterviewScreen extends ConsumerStatefulWidget {
  final Future<bool> Function()? onDrillCompleted;

  const MockInterviewScreen({
    super.key,
    this.onDrillCompleted,
  });

  @override
  ConsumerState<MockInterviewScreen> createState() =>
      _MockInterviewScreenState();
}

class _MockInterviewScreenState extends ConsumerState<MockInterviewScreen> {
  final _answerController = TextEditingController();
  bool _isRewriteExpanded = false;
  String? _validationError;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final notifier = ref.read(interviewProvider.notifier);
      final currentStage = ref.read(interviewProvider).stage;
      if (currentStage == InterviewFlowStage.summary) {
        notifier.resetToSetup();
      } else {
        notifier.loadHistory(silent: true);
      }
    });
  }

  @override
  void dispose() {
    _answerController.dispose();
    super.dispose();
  }

  String? _resolveLatestScanToken() {
    final activeToken = ref.read(cvScanProvider).scanToken?.trim();
    if (activeToken != null && activeToken.isNotEmpty) {
      return activeToken;
    }
    final history = ref.read(careerProvider).scoreHistory;
    if (history.isNotEmpty) {
      final latestToken = history.last.scanToken.trim();
      if (latestToken.isNotEmpty) return latestToken;
    }
    return null;
  }

  Future<void> _handleStartDrill() async {
    setState(() {
      _validationError = null;
      _isRewriteExpanded = false;
    });
    _answerController.clear();
    final scanToken = _resolveLatestScanToken();
    await ref.read(interviewProvider.notifier).startDrill(scanToken: scanToken);
  }

  Future<void> _handleCheckAnswer() async {
    final answer = _answerController.text.trim();
    if (answer.isEmpty) {
      setState(() {
        _validationError = 'Enter your answer before checking.';
      });
      return;
    }
    setState(() {
      _validationError = null;
      _isRewriteExpanded = false;
    });
    FocusScope.of(context).unfocus();
    await ref.read(interviewProvider.notifier).submitAnswer(answer);
  }

  void _handleNextQuestion() {
    setState(() {
      _validationError = null;
      _isRewriteExpanded = false;
    });
    _answerController.clear();
    ref.read(interviewProvider.notifier).nextQuestionOrFinish();
  }

  Future<void> _handleFinishDrill(InterviewState interviewState) async {
    final sessionId = interviewState.activeSession?.sessionId ?? '';
    final alreadyAwarded =
        sessionId.isNotEmpty && interviewState.awardedSessionId == sessionId;

    setState(() {
      _validationError = null;
      _isRewriteExpanded = false;
    });
    _answerController.clear();
    ref.read(interviewProvider.notifier).nextQuestionOrFinish();

    if (!alreadyAwarded && sessionId.isNotEmpty) {
      ref.read(interviewProvider.notifier).markXpAwarded(sessionId);
      final didLevelUp = (await widget.onDrillCompleted?.call()) ?? false;
      if (!mounted) return;
      if (didLevelUp) {
        ScaffoldMessenger.of(context).clearSnackBars();
      }
    }
  }

  void _handlePracticeAgain() {
    setState(() {
      _validationError = null;
      _isRewriteExpanded = false;
    });
    _answerController.clear();
    ref.read(interviewProvider.notifier).resetToSetup();
  }

  void _handleDone() {
    _answerController.clear();
    ref.read(interviewProvider.notifier).resetToSetup();
    Navigator.of(context).maybePop();
  }

  @override
  Widget build(BuildContext context) {
    final interviewState = ref.watch(interviewProvider);

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Mock Interview'),
      ),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 760),
            child: _buildStageBody(interviewState),
          ),
        ),
      ),
    );
  }

  Widget _buildStageBody(InterviewState interviewState) {
    switch (interviewState.stage) {
      case InterviewFlowStage.setup:
        return _buildSetupView(interviewState);
      case InterviewFlowStage.activeDrill:
        return _buildActiveDrillView(interviewState);
      case InterviewFlowStage.summary:
        return _buildSummaryView(interviewState);
    }
  }

  Widget _buildSetupView(InterviewState interviewState) {
    final completedHistory =
        interviewState.history.where((s) => s.isCompleted).toList();
    final activeError = _validationError ?? interviewState.errorMessage;

    return RefreshIndicator(
      color: AppColors.terracotta,
      backgroundColor: AppColors.surface,
      onRefresh: () => ref.read(interviewProvider.notifier).loadHistory(),
      child: SingleChildScrollView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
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
                    '3-Question Drill',
                    style: AppTheme.display(
                      fontSize: 18,
                      fontWeight: FontWeight.w700,
                      color: AppColors.white,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Practice STAR answers tailored to your CV.',
                    style: AppTheme.body(
                      fontSize: 13,
                      color: AppColors.textSecondary,
                    ),
                  ),
                  const SizedBox(height: 16),
                  Text(
                    'Interview Mode',
                    style: AppTheme.label(
                      fontSize: 12.5,
                      color: AppColors.textSecondary,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: InterviewType.values.map((type) {
                      final selected = interviewState.selectedType == type;
                      return _buildSelectPill(
                        label: type.label,
                        selected: selected,
                        onTap: interviewState.isStarting
                            ? null
                            : () => ref
                                .read(interviewProvider.notifier)
                                .setInterviewType(type),
                      );
                    }).toList(),
                  ),
                  const SizedBox(height: 16),
                  Text(
                    'Language',
                    style: AppTheme.label(
                      fontSize: 12.5,
                      color: AppColors.textSecondary,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: const [
                      ('auto', 'Auto'),
                      ('en', 'EN'),
                      ('id', 'ID'),
                    ].map((entry) {
                      final code = entry.$1;
                      final label = entry.$2;
                      final selected = interviewState.selectedLanguage == code;
                      return _buildSelectPill(
                        label: label,
                        selected: selected,
                        onTap: interviewState.isStarting
                            ? null
                            : () => ref
                                .read(interviewProvider.notifier)
                                .setLanguage(code),
                      );
                    }).toList(),
                  ),
                  if (activeError != null) ...[
                    const SizedBox(height: 16),
                    _buildInlineError(
                      activeError,
                      onDismiss: () {
                        setState(() => _validationError = null);
                        ref.read(interviewProvider.notifier).clearError();
                      },
                    ),
                  ],
                  const SizedBox(height: 24),
                  ElevatedButton(
                    onPressed:
                        interviewState.isStarting ? null : _handleStartDrill,
                    child: interviewState.isStarting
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
                                'Starting...',
                                style: AppTheme.body(
                                  color: AppColors.white,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                            ],
                          )
                        : const Text('Start 3-Question Drill'),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 24),
            Row(
              children: [
                Expanded(
                  child: Text(
                    'Past Sessions',
                    style: AppTheme.display(
                      fontSize: 16,
                      fontWeight: FontWeight.w700,
                      color: AppColors.white,
                    ),
                  ),
                ),
                if (interviewState.isLoadingHistory)
                  const SizedBox(
                    width: 16,
                    height: 16,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: AppColors.terracotta,
                    ),
                  ),
              ],
            ),
            const SizedBox(height: 12),
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: AppColors.surface,
                borderRadius: BorderRadius.circular(16),
                border: Border.all(color: AppColors.border),
              ),
              child: completedHistory.isEmpty
                  ? Text(
                      'No completed drills yet. Start your first session.',
                      style: AppTheme.body(
                        fontSize: 13,
                        color: AppColors.textSecondary,
                      ),
                    )
                  : ListView.separated(
                      shrinkWrap: true,
                      physics: const NeverScrollableScrollPhysics(),
                      itemCount: completedHistory.length,
                      separatorBuilder: (_, __) => const Divider(
                        color: AppColors.border,
                        height: 24,
                      ),
                      itemBuilder: (context, index) {
                        return _buildHistoryRow(completedHistory[index]);
                      },
                    ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildHistoryRow(InterviewSession session) {
    final score = (session.overallScore ?? 0).clamp(0, 100);
    final scoreColor = AppColors.getScoreColor(score);

    return Row(
      children: [
        Expanded(
          child: Text(
            session.roleTitle,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: AppTheme.body(
              fontSize: 13.5,
              fontWeight: FontWeight.w600,
              color: AppColors.white,
            ),
          ),
        ),
        const SizedBox(width: 8),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
          decoration: BoxDecoration(
            color: AppColors.surfaceElevated,
            borderRadius: BorderRadius.circular(999),
          ),
          child: Text(
            session.interviewType.shortLabel,
            style: AppTheme.label(
              fontSize: 11,
              color: AppColors.textSecondary,
            ),
          ),
        ),
        const SizedBox(width: 8),
        Text(
          session.dateLabel,
          style: AppTheme.numeric(
            fontSize: 11.5,
            fontWeight: FontWeight.w500,
            color: AppColors.textMuted,
          ),
        ),
        const SizedBox(width: 8),
        Text(
          '$score/100',
          style: AppTheme.numeric(
            fontSize: 13,
            fontWeight: FontWeight.w700,
            color: scoreColor,
          ),
        ),
      ],
    );
  }

  Widget _buildActiveDrillView(InterviewState interviewState) {
    final session = interviewState.activeSession;
    final question = interviewState.currentQuestion;
    if (session == null || question == null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: OutlinedButton(
            onPressed: _handlePracticeAgain,
            child: const Text('Back to Setup'),
          ),
        ),
      );
    }

    final qIdx = interviewState.currentQuestionIndex;
    final total = interviewState.totalQuestions;
    final evaluation = interviewState.currentEvaluation;
    final isLastQuestion = qIdx + 1 >= total;
    final activeError = _validationError ?? interviewState.errorMessage;

    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  'Question ${qIdx + 1} of $total',
                  style: AppTheme.numeric(
                    fontSize: 13,
                    fontWeight: FontWeight.w700,
                    color: AppColors.white,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                decoration: BoxDecoration(
                  color: AppColors.surfaceElevated,
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(
                  session.interviewType.shortLabel,
                  style: AppTheme.label(
                    fontSize: 11,
                    color: AppColors.textSecondary,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          ClipRRect(
            borderRadius: BorderRadius.circular(999),
            child: LinearProgressIndicator(
              value: ((qIdx + 1) / total).clamp(0.0, 1.0),
              minHeight: 4,
              backgroundColor: AppColors.surfaceElevated,
              valueColor: const AlwaysStoppedAnimation<Color>(
                AppColors.terracotta,
              ),
            ),
          ),
          const SizedBox(height: 16),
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
                if (question.contextTag.isNotEmpty ||
                    question.focusArea.isNotEmpty) ...[
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      if (question.contextTag.isNotEmpty)
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 12,
                            vertical: 4,
                          ),
                          decoration: BoxDecoration(
                            color: AppColors.surfaceElevated,
                            borderRadius: BorderRadius.circular(999),
                          ),
                          child: Text(
                            question.contextTag,
                            style: AppTheme.label(
                              fontSize: 11.5,
                              color: AppColors.terracottaBright,
                            ),
                          ),
                        ),
                      if (question.focusArea.isNotEmpty)
                        Text(
                          question.focusArea,
                          style: AppTheme.label(
                            fontSize: 12,
                            fontWeight: FontWeight.w500,
                            color: AppColors.textSecondary,
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 12),
                ],
                Text(
                  question.question,
                  style: AppTheme.display(
                    fontSize: 17,
                    fontWeight: FontWeight.w700,
                    color: AppColors.white,
                    height: 1.4,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),
          TextField(
            controller: _answerController,
            readOnly: evaluation != null || interviewState.isEvaluating,
            minLines: 4,
            maxLines: 7,
            style: AppTheme.body(color: AppColors.white, height: 1.45),
            decoration: const InputDecoration(
              labelText: 'Your Answer',
              hintText: 'Share situation, action, and result',
              alignLabelWithHint: true,
            ),
          ),
          if (activeError != null) ...[
            const SizedBox(height: 12),
            _buildInlineError(
              activeError,
              onDismiss: () {
                setState(() => _validationError = null);
                ref.read(interviewProvider.notifier).clearError();
              },
            ),
          ],
          const SizedBox(height: 16),
          if (evaluation == null)
            ElevatedButton(
              onPressed:
                  interviewState.isEvaluating ? null : _handleCheckAnswer,
              child: interviewState.isEvaluating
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
                          'Evaluating...',
                          style: AppTheme.body(
                            color: AppColors.white,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ],
                    )
                  : const Text('Check Answer'),
            )
          else ...[
            _buildEvaluationCard(evaluation),
            const SizedBox(height: 24),
            ElevatedButton(
              onPressed: isLastQuestion
                  ? () => _handleFinishDrill(interviewState)
                  : _handleNextQuestion,
              child: Text(isLastQuestion ? 'Finish Drill' : 'Next Question'),
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildEvaluationCard(AnswerEvaluation evaluation) {
    final scoreColor = AppColors.getScoreColor(evaluation.score);
    final star = evaluation.starBreakdown;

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
            children: [
              Expanded(
                child: Text(
                  'STAR Feedback',
                  style: AppTheme.display(
                    fontSize: 16,
                    fontWeight: FontWeight.w700,
                    color: AppColors.white,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Text(
                '${evaluation.score}/100',
                style: AppTheme.numeric(
                  fontSize: 22,
                  fontWeight: FontWeight.w800,
                  color: scoreColor,
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              _buildStarPill('S · Situation', star.situation),
              _buildStarPill('T · Task', star.task),
              _buildStarPill('A · Action', star.action),
              _buildStarPill('R · Result', star.result),
            ],
          ),
          const Divider(color: AppColors.border, height: 24),
          _buildFeedbackLine(
            label: 'Strength',
            text: evaluation.strength.isNotEmpty
                ? evaluation.strength
                : 'Clear core response.',
            toneColor: AppColors.emerald,
          ),
          const SizedBox(height: 12),
          _buildFeedbackLine(
            label: 'Improvement',
            text: evaluation.improvement.isNotEmpty
                ? evaluation.improvement
                : 'Add specific action steps and measurable results.',
            toneColor: AppColors.amber,
          ),
          if (evaluation.sampleRewrite.isNotEmpty) ...[
            const Divider(color: AppColors.border, height: 24),
            InkWell(
              onTap: () {
                setState(() => _isRewriteExpanded = !_isRewriteExpanded);
              },
              borderRadius: BorderRadius.circular(8),
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        'Stronger STAR Example',
                        style: AppTheme.label(
                          fontSize: 13,
                          fontWeight: FontWeight.w700,
                          color: AppColors.white,
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Icon(
                      _isRewriteExpanded
                          ? Icons.expand_less_rounded
                          : Icons.expand_more_rounded,
                      size: 20,
                      color: AppColors.textMuted,
                    ),
                  ],
                ),
              ),
            ),
            if (_isRewriteExpanded) ...[
              const SizedBox(height: 8),
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: AppColors.surfaceElevated,
                  borderRadius: BorderRadius.circular(12),
                ),
                child: PlaceholderRichText(
                  text: evaluation.sampleRewrite,
                  fontSize: 13.5,
                ),
              ),
            ],
          ],
        ],
      ),
    );
  }

  Widget _buildStarPill(String label, bool present) {
    final bgColor = present
        ? AppColors.emerald.withValues(alpha: 0.16)
        : AppColors.surfaceElevated;
    final fgColor = present ? AppColors.emerald : AppColors.textMuted;

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
      decoration: BoxDecoration(
        color: bgColor,
        borderRadius: BorderRadius.circular(999),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(
            present ? Icons.check_rounded : Icons.remove_rounded,
            size: 14,
            color: fgColor,
          ),
          const SizedBox(width: 4),
          Text(
            label,
            style: AppTheme.label(
              fontSize: 12,
              fontWeight: present ? FontWeight.w700 : FontWeight.w500,
              color: fgColor,
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildFeedbackLine({
    required String label,
    required String text,
    required Color toneColor,
  }) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
          decoration: BoxDecoration(
            color: toneColor.withValues(alpha: 0.14),
            borderRadius: BorderRadius.circular(8),
          ),
          child: Text(
            label,
            style: AppTheme.label(
              fontSize: 11,
              fontWeight: FontWeight.w700,
              color: toneColor,
            ),
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            text,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: AppTheme.body(
              fontSize: 13,
              color: AppColors.textPrimary,
              height: 1.4,
            ),
          ),
        ),
      ],
    );
  }

  Widget _buildSummaryView(InterviewState interviewState) {
    final session = interviewState.activeSession;
    final total = interviewState.totalQuestions;
    final overallScore = interviewState.computedOverallScore;
    final scoreColor = AppColors.getScoreColor(overallScore);

    final evaluations = interviewState.evaluationsByIndex.values;
    final sCount = evaluations.where((e) => e.starBreakdown.situation).length;
    final tCount = evaluations.where((e) => e.starBreakdown.task).length;
    final aCount = evaluations.where((e) => e.starBreakdown.action).length;
    final rCount = evaluations.where((e) => e.starBreakdown.result).length;

    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
      child: Container(
        padding: const EdgeInsets.all(24),
        decoration: BoxDecoration(
          color: AppColors.surface,
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: AppColors.border),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'Drill Complete',
              style: AppTheme.display(
                fontSize: 20,
                fontWeight: FontWeight.w700,
                color: AppColors.white,
              ),
            ),
            if (session != null) ...[
              const SizedBox(height: 4),
              Text(
                '${session.roleTitle} · ${session.interviewType.label}',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: AppTheme.body(
                  fontSize: 13,
                  color: AppColors.textSecondary,
                ),
              ),
            ],
            const SizedBox(height: 24),
            Center(
              child: Column(
                children: [
                  Text(
                    '$overallScore/100',
                    style: AppTheme.numeric(
                      fontSize: 44,
                      fontWeight: FontWeight.w800,
                      color: scoreColor,
                      height: 1.0,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    'Readiness Score',
                    style: AppTheme.label(
                      fontSize: 12,
                      color: AppColors.textMuted,
                    ),
                  ),
                  const SizedBox(height: 12),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 12,
                      vertical: 8,
                    ),
                    decoration: BoxDecoration(
                      color: AppColors.emerald.withValues(alpha: 0.16),
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const Icon(
                          Icons.verified_rounded,
                          size: 16,
                          color: AppColors.emerald,
                        ),
                        const SizedBox(width: 8),
                        Text(
                          '+100 XP',
                          style: AppTheme.numeric(
                            fontSize: 13,
                            fontWeight: FontWeight.w700,
                            color: AppColors.emerald,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
            const Divider(color: AppColors.border, height: 32),
            Text(
              'STAR Coverage',
              style: AppTheme.label(
                fontSize: 13,
                fontWeight: FontWeight.w700,
                color: AppColors.white,
              ),
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(child: _buildStarCoverageTile('S', sCount, total)),
                const SizedBox(width: 8),
                Expanded(child: _buildStarCoverageTile('T', tCount, total)),
                const SizedBox(width: 8),
                Expanded(child: _buildStarCoverageTile('A', aCount, total)),
                const SizedBox(width: 8),
                Expanded(child: _buildStarCoverageTile('R', rCount, total)),
              ],
            ),
            const SizedBox(height: 24),
            ElevatedButton(
              onPressed: _handlePracticeAgain,
              child: const Text('Practice Again'),
            ),
            const SizedBox(height: 12),
            OutlinedButton(
              onPressed: _handleDone,
              child: const Text('Done'),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildStarCoverageTile(String letter, int count, int total) {
    final fullCoverage = total > 0 && count >= total;
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 8),
      decoration: BoxDecoration(
        color: AppColors.surfaceElevated,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Column(
        children: [
          Text(
            letter,
            style: AppTheme.label(
              fontSize: 12,
              color: AppColors.textSecondary,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            '$count/$total',
            style: AppTheme.numeric(
              fontSize: 16,
              fontWeight: FontWeight.w700,
              color: fullCoverage ? AppColors.emerald : AppColors.white,
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildSelectPill({
    required String label,
    required bool selected,
    required VoidCallback? onTap,
  }) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(999),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
        decoration: BoxDecoration(
          color: selected
              ? AppColors.terracotta.withValues(alpha: 0.2)
              : AppColors.surfaceElevated,
          borderRadius: BorderRadius.circular(999),
        ),
        child: Text(
          label,
          style: AppTheme.label(
            fontSize: 12.5,
            fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
            color: selected
                ? AppColors.terracottaBright
                : AppColors.textSecondary,
          ),
        ),
      ),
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
}
