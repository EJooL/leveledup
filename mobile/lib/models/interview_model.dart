String _formatInterviewDate(String rawDate) {
  if (rawDate.isEmpty) return 'Today';
  final parsed = DateTime.tryParse(rawDate);
  if (parsed == null) return 'Today';
  final local = parsed.toLocal();
  final m = local.month.toString().padLeft(2, '0');
  final d = local.day.toString().padLeft(2, '0');
  return '${local.year}-$m-$d';
}

int _parseInterviewInt(dynamic raw, {int fallback = 0}) {
  if (raw is num) return raw.round();
  return int.tryParse(raw?.toString() ?? '') ?? fallback;
}

enum InterviewType {
  hr,
  user,
}

extension InterviewTypeExtension on InterviewType {
  String get apiValue => this == InterviewType.user ? 'user' : 'hr';

  String get label =>
      this == InterviewType.user ? 'User & Technical' : 'HR Screening';

  String get shortLabel => this == InterviewType.user ? 'User' : 'HR';

  static InterviewType fromApi(String? raw) {
    return raw?.trim().toLowerCase() == 'user'
        ? InterviewType.user
        : InterviewType.hr;
  }
}

class StarBreakdown {
  final bool situation;
  final bool task;
  final bool action;
  final bool result;

  const StarBreakdown({
    this.situation = false,
    this.task = false,
    this.action = false,
    this.result = false,
  });

  int get presentCount =>
      (situation ? 1 : 0) +
      (task ? 1 : 0) +
      (action ? 1 : 0) +
      (result ? 1 : 0);

  factory StarBreakdown.fromJson(Map<String, dynamic>? json) {
    if (json == null) return const StarBreakdown();
    return StarBreakdown(
      situation: json['situation'] == true,
      task: json['task'] == true,
      action: json['action'] == true,
      result: json['result'] == true,
    );
  }
}

class InterviewQuestion {
  final int index;
  final String question;
  final String contextTag;
  final String focusArea;

  const InterviewQuestion({
    required this.index,
    required this.question,
    this.contextTag = '',
    this.focusArea = '',
  });

  factory InterviewQuestion.fromJson(
    Map<String, dynamic> json, {
    int fallbackIndex = 0,
  }) {
    return InterviewQuestion(
      index: _parseInterviewInt(json['index'], fallback: fallbackIndex),
      question: json['question']?.toString().trim() ?? '',
      contextTag: json['contextTag']?.toString().trim() ?? '',
      focusArea: json['focusArea']?.toString().trim() ?? '',
    );
  }
}

class AnswerEvaluation {
  final int questionIndex;
  final String userAnswer;
  final int score;
  final StarBreakdown starBreakdown;
  final String strength;
  final String improvement;
  final String sampleRewrite;

  const AnswerEvaluation({
    required this.questionIndex,
    this.userAnswer = '',
    required this.score,
    this.starBreakdown = const StarBreakdown(),
    this.strength = '',
    this.improvement = '',
    this.sampleRewrite = '',
  });

  factory AnswerEvaluation.fromJson(
    Map<String, dynamic> json, {
    String fallbackAnswer = '',
    int fallbackIndex = 0,
  }) {
    final rawBreakdown = json['starBreakdown'];
    final breakdownMap = rawBreakdown is Map
        ? Map<String, dynamic>.from(rawBreakdown)
        : null;
    final parsedAnswer = json['userAnswer']?.toString().trim() ?? '';

    return AnswerEvaluation(
      questionIndex:
          _parseInterviewInt(json['questionIndex'], fallback: fallbackIndex),
      userAnswer: parsedAnswer.isNotEmpty ? parsedAnswer : fallbackAnswer,
      score: _parseInterviewInt(json['score']).clamp(0, 100),
      starBreakdown: StarBreakdown.fromJson(breakdownMap),
      strength: json['strength']?.toString().trim() ?? '',
      improvement: json['improvement']?.toString().trim() ?? '',
      sampleRewrite: json['sampleRewrite']?.toString().trim() ?? '',
    );
  }
}

class InterviewSession {
  final String sessionId;
  final String roleTitle;
  final InterviewType interviewType;
  final String language;
  final List<InterviewQuestion> questions;
  final List<AnswerEvaluation> evaluations;
  final int? overallScore;
  final String? completedAt;
  final String createdAt;
  final String dateLabel;

  const InterviewSession({
    required this.sessionId,
    required this.roleTitle,
    required this.interviewType,
    this.language = 'en',
    this.questions = const [],
    this.evaluations = const [],
    this.overallScore,
    this.completedAt,
    this.createdAt = '',
    this.dateLabel = 'Today',
  });

  bool get isCompleted =>
      (completedAt != null && completedAt!.trim().isNotEmpty) ||
      overallScore != null;

  static List<InterviewQuestion> _parseQuestions(dynamic raw) {
    if (raw is! List) return const [];
    final parsed = <InterviewQuestion>[];
    for (var i = 0; i < raw.length; i++) {
      final item = raw[i];
      if (item is Map) {
        parsed.add(
          InterviewQuestion.fromJson(
            Map<String, dynamic>.from(item),
            fallbackIndex: i,
          ),
        );
      }
    }
    return parsed;
  }

  static List<AnswerEvaluation> _parseEvaluations(dynamic raw) {
    if (raw is List) {
      final parsed = <AnswerEvaluation>[];
      for (var i = 0; i < raw.length; i++) {
        final item = raw[i];
        if (item is Map) {
          parsed.add(
            AnswerEvaluation.fromJson(
              Map<String, dynamic>.from(item),
              fallbackIndex: i,
            ),
          );
        }
      }
      return parsed;
    }
    if (raw is Map) {
      final parsed = <AnswerEvaluation>[];
      raw.forEach((key, value) {
        if (value is Map) {
          final fallbackIdx = int.tryParse(key.toString()) ?? parsed.length;
          parsed.add(
            AnswerEvaluation.fromJson(
              Map<String, dynamic>.from(value),
              fallbackIndex: fallbackIdx,
            ),
          );
        }
      });
      parsed.sort((a, b) => a.questionIndex.compareTo(b.questionIndex));
      return parsed;
    }
    return const [];
  }

  factory InterviewSession.fromStartJson(Map<String, dynamic> json) {
    final createdAt = json['createdAt']?.toString() ?? '';
    final role = json['roleTitle']?.toString().trim() ?? '';
    return InterviewSession(
      sessionId: json['sessionId']?.toString() ?? '',
      roleTitle: role.isNotEmpty ? role : 'Professional',
      interviewType: InterviewTypeExtension.fromApi(
        json['interviewType']?.toString(),
      ),
      language: json['language']?.toString() == 'id' ? 'id' : 'en',
      questions: _parseQuestions(json['questions']),
      evaluations: const [],
      overallScore: null,
      completedAt: null,
      createdAt: createdAt,
      dateLabel: _formatInterviewDate(createdAt),
    );
  }

  factory InterviewSession.fromHistoryJson(Map<String, dynamic> json) {
    final createdAt = json['createdAt']?.toString() ?? '';
    final rawCompleted = json['completedAt']?.toString().trim();
    final completedAt =
        (rawCompleted != null && rawCompleted.isNotEmpty) ? rawCompleted : null;
    final rawScore = json['overallScore'];
    final int? overallScore = rawScore is num
        ? rawScore.round().clamp(0, 100)
        : int.tryParse(rawScore?.toString() ?? '')?.clamp(0, 100);
    final role = json['roleTitle']?.toString().trim() ?? '';
    final dateSource = completedAt ?? createdAt;

    return InterviewSession(
      sessionId: json['sessionId']?.toString() ?? '',
      roleTitle: role.isNotEmpty ? role : 'Professional',
      interviewType: InterviewTypeExtension.fromApi(
        json['interviewType']?.toString(),
      ),
      language: json['language']?.toString() == 'id' ? 'id' : 'en',
      questions: _parseQuestions(json['questions']),
      evaluations: _parseEvaluations(json['evaluations']),
      overallScore: overallScore,
      completedAt: completedAt,
      createdAt: createdAt,
      dateLabel: _formatInterviewDate(dateSource),
    );
  }

  InterviewSession copyWith({
    String? sessionId,
    String? roleTitle,
    InterviewType? interviewType,
    String? language,
    List<InterviewQuestion>? questions,
    List<AnswerEvaluation>? evaluations,
    int? overallScore,
    bool clearOverallScore = false,
    String? completedAt,
    bool clearCompletedAt = false,
    String? createdAt,
    String? dateLabel,
  }) {
    return InterviewSession(
      sessionId: sessionId ?? this.sessionId,
      roleTitle: roleTitle ?? this.roleTitle,
      interviewType: interviewType ?? this.interviewType,
      language: language ?? this.language,
      questions: questions ?? this.questions,
      evaluations: evaluations ?? this.evaluations,
      overallScore:
          clearOverallScore ? null : (overallScore ?? this.overallScore),
      completedAt:
          clearCompletedAt ? null : (completedAt ?? this.completedAt),
      createdAt: createdAt ?? this.createdAt,
      dateLabel: dateLabel ?? this.dateLabel,
    );
  }
}
