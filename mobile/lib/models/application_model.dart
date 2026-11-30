String _formatApplicationDate(String rawDate) {
  if (rawDate.isEmpty) return 'Today';
  final parsed = DateTime.tryParse(rawDate);
  if (parsed == null) return 'Today';
  final local = parsed.toLocal();
  final m = local.month.toString().padLeft(2, '0');
  final d = local.day.toString().padLeft(2, '0');
  return '${local.year}-$m-$d';
}

List<String> _parseStringList(dynamic raw) {
  if (raw is! List) return const [];
  return raw
      .map((item) => item?.toString().trim() ?? '')
      .where((item) => item.isNotEmpty)
      .toList();
}

int _parseScore(dynamic raw) {
  if (raw is num) return raw.round().clamp(0, 100);
  final parsed = int.tryParse(raw?.toString() ?? '');
  return (parsed ?? 0).clamp(0, 100);
}

enum ApplicationStatus {
  applied,
  hrInterview,
  userInterview,
  offer,
  rejected,
}

extension ApplicationStatusExtension on ApplicationStatus {
  String get apiValue {
    switch (this) {
      case ApplicationStatus.applied:
        return 'applied';
      case ApplicationStatus.hrInterview:
        return 'hr_interview';
      case ApplicationStatus.userInterview:
        return 'user_interview';
      case ApplicationStatus.offer:
        return 'offer';
      case ApplicationStatus.rejected:
        return 'rejected';
    }
  }

  String get shortLabel {
    switch (this) {
      case ApplicationStatus.applied:
        return 'Applied';
      case ApplicationStatus.hrInterview:
        return 'HR';
      case ApplicationStatus.userInterview:
        return 'User';
      case ApplicationStatus.offer:
        return 'Offer';
      case ApplicationStatus.rejected:
        return 'Rejected';
    }
  }

  static ApplicationStatus fromApi(String? raw) {
    switch (raw?.trim().toLowerCase()) {
      case 'hr_interview':
        return ApplicationStatus.hrInterview;
      case 'user_interview':
        return ApplicationStatus.userInterview;
      case 'offer':
        return ApplicationStatus.offer;
      case 'rejected':
        return ApplicationStatus.rejected;
      case 'applied':
      default:
        return ApplicationStatus.applied;
    }
  }
}

class JdMatchResult {
  final String companyName;
  final String roleTitle;
  final String jdText;
  final int matchScore;
  final String language;
  final List<String> matchedKeywords;
  final List<String> missingKeywords;
  final List<String> tailoringTips;
  final String outreachNote;
  final bool usedLatestScanFallback;
  final String? matchedScanToken;
  final String? matchedCvName;

  const JdMatchResult({
    required this.companyName,
    required this.roleTitle,
    required this.jdText,
    required this.matchScore,
    required this.language,
    required this.matchedKeywords,
    required this.missingKeywords,
    required this.tailoringTips,
    required this.outreachNote,
    required this.usedLatestScanFallback,
    this.matchedScanToken,
    this.matchedCvName,
  });

  factory JdMatchResult.fromJson(
    Map<String, dynamic> json, {
    String? jdText,
  }) {
    final rawToken = json['matchedScanToken']?.toString().trim();
    final rawName = json['matchedCvName']?.toString().trim();
    return JdMatchResult(
      companyName: json['companyName']?.toString() ?? '',
      roleTitle: json['roleTitle']?.toString() ?? '',
      jdText: json['jdText']?.toString() ?? jdText ?? '',
      matchScore: _parseScore(json['matchScore']),
      language: json['language']?.toString() == 'id' ? 'id' : 'en',
      matchedKeywords: _parseStringList(json['matchedKeywords']),
      missingKeywords: _parseStringList(json['missingKeywords']),
      tailoringTips: _parseStringList(json['tailoringTips']),
      outreachNote: json['outreachNote']?.toString() ?? '',
      usedLatestScanFallback: json['usedLatestScanFallback'] == true,
      matchedScanToken:
          (rawToken != null && rawToken.isNotEmpty) ? rawToken : null,
      matchedCvName: (rawName != null && rawName.isNotEmpty) ? rawName : null,
    );
  }
}

class JobApplication {
  final String id;
  final String companyName;
  final String roleTitle;
  final String jdText;
  final int matchScore;
  final List<String> matchedKeywords;
  final List<String> missingKeywords;
  final List<String> tailoringTips;
  final ApplicationStatus status;
  final String createdAt;
  final String updatedAt;
  final String dateLabel;

  const JobApplication({
    required this.id,
    required this.companyName,
    required this.roleTitle,
    required this.jdText,
    required this.matchScore,
    required this.matchedKeywords,
    required this.missingKeywords,
    required this.tailoringTips,
    required this.status,
    required this.createdAt,
    required this.updatedAt,
    required this.dateLabel,
  });

  factory JobApplication.fromJson(Map<String, dynamic> json) {
    final createdAt = json['createdAt']?.toString() ?? '';
    final updatedAt = json['updatedAt']?.toString() ?? createdAt;
    return JobApplication(
      id: json['id']?.toString() ?? '',
      companyName: json['companyName']?.toString() ?? '',
      roleTitle: json['roleTitle']?.toString() ?? '',
      jdText: json['jdText']?.toString() ?? '',
      matchScore: _parseScore(json['matchScore']),
      matchedKeywords: _parseStringList(json['matchedKeywords']),
      missingKeywords: _parseStringList(json['missingKeywords']),
      tailoringTips: _parseStringList(json['tailoringTips']),
      status: ApplicationStatusExtension.fromApi(json['status']?.toString()),
      createdAt: createdAt,
      updatedAt: updatedAt,
      dateLabel: _formatApplicationDate(createdAt.isNotEmpty ? createdAt : updatedAt),
    );
  }

  JobApplication copyWith({
    String? id,
    String? companyName,
    String? roleTitle,
    String? jdText,
    int? matchScore,
    List<String>? matchedKeywords,
    List<String>? missingKeywords,
    List<String>? tailoringTips,
    ApplicationStatus? status,
    String? createdAt,
    String? updatedAt,
    String? dateLabel,
  }) {
    return JobApplication(
      id: id ?? this.id,
      companyName: companyName ?? this.companyName,
      roleTitle: roleTitle ?? this.roleTitle,
      jdText: jdText ?? this.jdText,
      matchScore: matchScore ?? this.matchScore,
      matchedKeywords: matchedKeywords ?? this.matchedKeywords,
      missingKeywords: missingKeywords ?? this.missingKeywords,
      tailoringTips: tailoringTips ?? this.tailoringTips,
      status: status ?? this.status,
      createdAt: createdAt ?? this.createdAt,
      updatedAt: updatedAt ?? this.updatedAt,
      dateLabel: dateLabel ?? this.dateLabel,
    );
  }
}
