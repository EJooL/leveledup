import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../core/network/api_client.dart';
import '../models/interview_model.dart';

enum InterviewFlowStage {
  setup,
  activeDrill,
  summary,
}

class InterviewState {
  final InterviewFlowStage stage;
  final InterviewType selectedType;
  final String selectedLanguage;
  final InterviewSession? activeSession;
  final int currentQuestionIndex;
  final Map<int, AnswerEvaluation> evaluationsByIndex;
  final List<InterviewSession> history;
  final bool isLoadingHistory;
  final bool isStarting;
  final bool isEvaluating;
  final String? errorMessage;
  final String? awardedSessionId;

  const InterviewState({
    this.stage = InterviewFlowStage.setup,
    this.selectedType = InterviewType.hr,
    this.selectedLanguage = 'auto',
    this.activeSession,
    this.currentQuestionIndex = 0,
    this.evaluationsByIndex = const {},
    this.history = const [],
    this.isLoadingHistory = false,
    this.isStarting = false,
    this.isEvaluating = false,
    this.errorMessage,
    this.awardedSessionId,
  });

  int get totalQuestions {
    final count = activeSession?.questions.length ?? 0;
    return count > 0 ? count : 3;
  }

  InterviewQuestion? get currentQuestion {
    final questions = activeSession?.questions ?? const <InterviewQuestion>[];
    if (questions.isEmpty) return null;
    if (currentQuestionIndex >= 0 && currentQuestionIndex < questions.length) {
      return questions[currentQuestionIndex];
    }
    for (final q in questions) {
      if (q.index == currentQuestionIndex) return q;
    }
    return null;
  }

  AnswerEvaluation? get currentEvaluation =>
      evaluationsByIndex[currentQuestionIndex];

  int get computedOverallScore {
    final sessionScore = activeSession?.overallScore;
    if (sessionScore != null) return sessionScore.clamp(0, 100);
    if (evaluationsByIndex.isEmpty) return 0;
    final total = evaluationsByIndex.values
        .fold<int>(0, (sum, item) => sum + item.score);
    return (total / evaluationsByIndex.length).round().clamp(0, 100);
  }

  InterviewState copyWith({
    InterviewFlowStage? stage,
    InterviewType? selectedType,
    String? selectedLanguage,
    InterviewSession? activeSession,
    bool clearActiveSession = false,
    int? currentQuestionIndex,
    Map<int, AnswerEvaluation>? evaluationsByIndex,
    List<InterviewSession>? history,
    bool? isLoadingHistory,
    bool? isStarting,
    bool? isEvaluating,
    String? errorMessage,
    bool clearError = false,
    String? awardedSessionId,
    bool clearAwardedSessionId = false,
  }) {
    return InterviewState(
      stage: stage ?? this.stage,
      selectedType: selectedType ?? this.selectedType,
      selectedLanguage: selectedLanguage ?? this.selectedLanguage,
      activeSession:
          clearActiveSession ? null : (activeSession ?? this.activeSession),
      currentQuestionIndex: currentQuestionIndex ?? this.currentQuestionIndex,
      evaluationsByIndex: evaluationsByIndex ?? this.evaluationsByIndex,
      history: history ?? this.history,
      isLoadingHistory: isLoadingHistory ?? this.isLoadingHistory,
      isStarting: isStarting ?? this.isStarting,
      isEvaluating: isEvaluating ?? this.isEvaluating,
      errorMessage: clearError ? null : (errorMessage ?? this.errorMessage),
      awardedSessionId: clearAwardedSessionId
          ? null
          : (awardedSessionId ?? this.awardedSessionId),
    );
  }
}

class InterviewNotifier extends StateNotifier<InterviewState> {
  final ApiClient? _injectedClient;
  ApiClient get _apiClient => _injectedClient ?? ApiClient();

  InterviewNotifier([ApiClient? apiClient])
      : _injectedClient = apiClient,
        super(const InterviewState()) {
    loadHistory();
  }

  Future<void> loadHistory({bool silent = false}) async {
    state = state.copyWith(
      isLoadingHistory: true,
      clearError: !silent,
    );
    try {
      final data = await _apiClient.fetchInterviewHistory();
      final rawSessions = data['sessions'];
      final parsed = rawSessions is List
          ? rawSessions
              .whereType<Map>()
              .map(
                (item) => InterviewSession.fromHistoryJson(
                  Map<String, dynamic>.from(item),
                ),
              )
              .where((session) => session.isCompleted)
              .toList()
          : <InterviewSession>[];

      state = state.copyWith(
        history: parsed,
        isLoadingHistory: false,
      );
    } catch (e) {
      state = state.copyWith(
        isLoadingHistory: false,
        errorMessage: silent
            ? state.errorMessage
            : e.toString().replaceFirst('Exception: ', ''),
      );
    }
  }

  void setInterviewType(InterviewType type) {
    if (state.selectedType == type) return;
    state = state.copyWith(
      selectedType: type,
      clearError: true,
    );
  }

  void setLanguage(String language) {
    final normalized =
        (language == 'en' || language == 'id') ? language : 'auto';
    if (state.selectedLanguage == normalized) return;
    state = state.copyWith(
      selectedLanguage: normalized,
      clearError: true,
    );
  }

  Future<bool> startDrill({String? scanToken}) async {
    if (state.isStarting) return false;
    state = state.copyWith(
      isStarting: true,
      clearError: true,
    );
    try {
      final data = await _apiClient.startInterviewSession(
        interviewType: state.selectedType.apiValue,
        language: state.selectedLanguage,
        scanToken: scanToken,
      );
      final session = InterviewSession.fromStartJson(data);
      if (session.sessionId.isEmpty || session.questions.isEmpty) {
        throw Exception('No interview questions returned. Please try again.');
      }

      state = state.copyWith(
        stage: InterviewFlowStage.activeDrill,
        activeSession: session,
        currentQuestionIndex: 0,
        evaluationsByIndex: const {},
        isStarting: false,
        clearAwardedSessionId: true,
        clearError: true,
      );
      return true;
    } catch (e) {
      state = state.copyWith(
        isStarting: false,
        errorMessage: e.toString().replaceFirst('Exception: ', ''),
      );
      return false;
    }
  }

  Future<AnswerEvaluation?> submitAnswer(String userAnswer) async {
    final session = state.activeSession;
    final question = state.currentQuestion;
    final trimmed = userAnswer.trim();

    if (session == null || question == null || state.isEvaluating) {
      return null;
    }
    if (trimmed.isEmpty) {
      state = state.copyWith(
        errorMessage: 'Write your answer before checking.',
      );
      return null;
    }

    state = state.copyWith(
      isEvaluating: true,
      clearError: true,
    );

    try {
      final data = await _apiClient.evaluateInterviewAnswer(
        sessionId: session.sessionId,
        questionIndex: question.index,
        question: question.question,
        userAnswer: trimmed,
        language: session.language,
      );

      final evaluation = AnswerEvaluation.fromJson(
        data,
        fallbackAnswer: trimmed,
        fallbackIndex: state.currentQuestionIndex,
      );

      final updatedMap = Map<int, AnswerEvaluation>.from(
        state.evaluationsByIndex,
      )..[state.currentQuestionIndex] = evaluation;

      final orderedEvaluations = updatedMap.entries.toList()
        ..sort((a, b) => a.key.compareTo(b.key));
      final evaluationsList =
          orderedEvaluations.map((entry) => entry.value).toList();

      final sessionCompleted = data['sessionCompleted'] == true;
      final rawOverall = data['overallScore'];
      final int? overallScore = rawOverall is num
          ? rawOverall.round().clamp(0, 100)
          : int.tryParse(rawOverall?.toString() ?? '')?.clamp(0, 100);

      final updatedSession = session.copyWith(
        evaluations: evaluationsList,
        overallScore: overallScore ?? session.overallScore,
        completedAt: sessionCompleted
            ? (session.completedAt?.isNotEmpty == true
                ? session.completedAt
                : DateTime.now().toIso8601String())
            : session.completedAt,
      );

      state = state.copyWith(
        activeSession: updatedSession,
        evaluationsByIndex: updatedMap,
        isEvaluating: false,
        clearError: true,
      );
      return evaluation;
    } catch (e) {
      state = state.copyWith(
        isEvaluating: false,
        errorMessage: e.toString().replaceFirst('Exception: ', ''),
      );
      return null;
    }
  }

  void nextQuestionOrFinish() {
    final total = state.totalQuestions;
    if (state.currentQuestionIndex + 1 < total) {
      state = state.copyWith(
        currentQuestionIndex: state.currentQuestionIndex + 1,
        clearError: true,
      );
      return;
    }

    var session = state.activeSession;
    if (session != null &&
        session.overallScore == null &&
        state.evaluationsByIndex.isNotEmpty) {
      final totalScore = state.evaluationsByIndex.values
          .fold<int>(0, (sum, item) => sum + item.score);
      final averageScore =
          (totalScore / state.evaluationsByIndex.length).round().clamp(0, 100);
      final ordered = state.evaluationsByIndex.entries.toList()
        ..sort((a, b) => a.key.compareTo(b.key));
      session = session.copyWith(
        overallScore: averageScore,
        evaluations: ordered.map((e) => e.value).toList(),
        completedAt: session.completedAt ?? DateTime.now().toIso8601String(),
      );
    }

    state = state.copyWith(
      stage: InterviewFlowStage.summary,
      activeSession: session,
      clearError: true,
    );
    loadHistory(silent: true);
  }

  void resetToSetup() {
    state = state.copyWith(
      stage: InterviewFlowStage.setup,
      clearActiveSession: true,
      currentQuestionIndex: 0,
      evaluationsByIndex: const {},
      clearAwardedSessionId: true,
      clearError: true,
    );
    loadHistory(silent: true);
  }

  void markXpAwarded(String sessionId) {
    if (sessionId.isEmpty) return;
    state = state.copyWith(awardedSessionId: sessionId);
  }

  void clearError() {
    state = state.copyWith(clearError: true);
  }
}

final interviewProvider =
    StateNotifierProvider<InterviewNotifier, InterviewState>(
  (ref) => InterviewNotifier(),
);
