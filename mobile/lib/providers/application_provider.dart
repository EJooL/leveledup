import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../core/network/api_client.dart';
import '../models/application_model.dart';

class ApplicationState {
  final List<JobApplication> applications;
  final JdMatchResult? currentMatch;
  final bool isLoadingList;
  final bool isMatching;
  final bool isSaving;
  final Set<String> updatingIds;
  final String? errorMessage;
  final bool savedCurrentMatch;

  const ApplicationState({
    this.applications = const [],
    this.currentMatch,
    this.isLoadingList = false,
    this.isMatching = false,
    this.isSaving = false,
    this.updatingIds = const {},
    this.errorMessage,
    this.savedCurrentMatch = false,
  });

  ApplicationState copyWith({
    List<JobApplication>? applications,
    JdMatchResult? currentMatch,
    bool clearCurrentMatch = false,
    bool? isLoadingList,
    bool? isMatching,
    bool? isSaving,
    Set<String>? updatingIds,
    String? errorMessage,
    bool clearError = false,
    bool? savedCurrentMatch,
  }) {
    return ApplicationState(
      applications: applications ?? this.applications,
      currentMatch:
          clearCurrentMatch ? null : (currentMatch ?? this.currentMatch),
      isLoadingList: isLoadingList ?? this.isLoadingList,
      isMatching: isMatching ?? this.isMatching,
      isSaving: isSaving ?? this.isSaving,
      updatingIds: updatingIds ?? this.updatingIds,
      errorMessage: clearError ? null : (errorMessage ?? this.errorMessage),
      savedCurrentMatch: savedCurrentMatch ?? this.savedCurrentMatch,
    );
  }
}

class ApplicationNotifier extends StateNotifier<ApplicationState> {
  final ApiClient? _injectedClient;
  ApiClient get _apiClient => _injectedClient ?? ApiClient();

  ApplicationNotifier([ApiClient? apiClient])
      : _injectedClient = apiClient,
        super(const ApplicationState()) {
    loadApplications();
  }

  Future<void> loadApplications() async {
    state = state.copyWith(isLoadingList: true, clearError: true);
    try {
      final data = await _apiClient.fetchApplications();
      final rawList = data['applications'];
      final parsed = rawList is List
          ? rawList
              .whereType<Map>()
              .map(
                (item) => JobApplication.fromJson(
                  Map<String, dynamic>.from(item),
                ),
              )
              .toList()
          : <JobApplication>[];

      state = state.copyWith(
        applications: parsed,
        isLoadingList: false,
      );
    } catch (e) {
      state = state.copyWith(
        isLoadingList: false,
        errorMessage: e.toString().replaceFirst('Exception: ', ''),
      );
    }
  }

  Future<void> matchJd({
    required String companyName,
    required String roleTitle,
    required String jdText,
    String? cvText,
    String? scanToken,
  }) async {
    state = state.copyWith(
      isMatching: true,
      clearError: true,
      savedCurrentMatch: false,
    );
    try {
      final data = await _apiClient.matchJobDescription(
        companyName: companyName,
        roleTitle: roleTitle,
        jdText: jdText,
        cvText: cvText,
        scanToken: scanToken,
      );
      final result = JdMatchResult.fromJson(data, jdText: jdText);
      state = state.copyWith(
        currentMatch: result,
        isMatching: false,
        savedCurrentMatch: false,
      );
    } catch (e) {
      state = state.copyWith(
        isMatching: false,
        errorMessage: e.toString().replaceFirst('Exception: ', ''),
      );
    }
  }

  Future<JobApplication?> saveCurrentMatch() async {
    final match = state.currentMatch;
    if (match == null || state.isSaving || state.savedCurrentMatch) {
      return null;
    }

    state = state.copyWith(isSaving: true, clearError: true);
    try {
      final data = await _apiClient.createApplication(
        companyName: match.companyName,
        roleTitle: match.roleTitle,
        jdText: match.jdText,
        matchScore: match.matchScore,
        matchedKeywords: match.matchedKeywords,
        missingKeywords: match.missingKeywords,
        tailoringTips: match.tailoringTips,
        status: ApplicationStatus.applied.apiValue,
      );
      final rawApp = data['application'];
      if (rawApp is! Map) {
        throw Exception('Invalid response when saving application.');
      }
      final created = JobApplication.fromJson(
        Map<String, dynamic>.from(rawApp),
      );
      final updatedList = [
        created,
        ...state.applications.where((app) => app.id != created.id),
      ];
      state = state.copyWith(
        applications: updatedList,
        isSaving: false,
        savedCurrentMatch: true,
      );
      return created;
    } catch (e) {
      state = state.copyWith(
        isSaving: false,
        errorMessage: e.toString().replaceFirst('Exception: ', ''),
      );
      return null;
    }
  }

  Future<bool> updateStatus(String id, ApplicationStatus status) async {
    final previous = state.applications;
    final nextUpdating = {...state.updatingIds, id};
    final optimistic = previous
        .map((app) => app.id == id ? app.copyWith(status: status) : app)
        .toList();

    state = state.copyWith(
      applications: optimistic,
      updatingIds: nextUpdating,
      clearError: true,
    );

    try {
      final data = await _apiClient.updateApplicationStatus(
        id: id,
        status: status.apiValue,
      );
      final rawApp = data['application'];
      final updatedApp = rawApp is Map
          ? JobApplication.fromJson(Map<String, dynamic>.from(rawApp))
          : null;

      final afterList = state.applications.map((app) {
        if (app.id != id) return app;
        return updatedApp ?? app.copyWith(status: status);
      }).toList();

      final remainingIds = Set<String>.from(state.updatingIds)..remove(id);
      state = state.copyWith(
        applications: afterList,
        updatingIds: remainingIds,
      );
      return true;
    } catch (e) {
      final remainingIds = Set<String>.from(state.updatingIds)..remove(id);
      state = state.copyWith(
        applications: previous,
        updatingIds: remainingIds,
        errorMessage: e.toString().replaceFirst('Exception: ', ''),
      );
      return false;
    }
  }

  Future<bool> deleteApplication(String id) async {
    final nextUpdating = {...state.updatingIds, id};
    state = state.copyWith(updatingIds: nextUpdating, clearError: true);

    try {
      await _apiClient.deleteApplication(id);
      final afterList =
          state.applications.where((app) => app.id != id).toList();
      final remainingIds = Set<String>.from(state.updatingIds)..remove(id);
      state = state.copyWith(
        applications: afterList,
        updatingIds: remainingIds,
      );
      return true;
    } catch (e) {
      final remainingIds = Set<String>.from(state.updatingIds)..remove(id);
      state = state.copyWith(
        updatingIds: remainingIds,
        errorMessage: e.toString().replaceFirst('Exception: ', ''),
      );
      return false;
    }
  }

  void clearMatch() {
    state = state.copyWith(
      clearCurrentMatch: true,
      savedCurrentMatch: false,
      clearError: true,
    );
  }

  void clearError() {
    state = state.copyWith(clearError: true);
  }
}

final applicationProvider =
    StateNotifierProvider<ApplicationNotifier, ApplicationState>(
  (ref) => ApplicationNotifier(),
);
