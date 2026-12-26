import { repositoryPathEditable } from "@t3tools/client-runtime/fd/multirepo";
import type { ProjectRepositoryInput } from "@t3tools/contracts/project";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";

export function RepositoryPathField({
  repository,
  index,
  label,
  placeholder,
  disabled,
  onChangeText,
}: {
  repository: Pick<ProjectRepositoryInput, "id" | "rootPath">;
  index: number;
  label: string;
  placeholder: string;
  disabled: boolean;
  onChangeText: (rootPath: string) => void;
}) {
  if (!repositoryPathEditable(repository, index)) {
    return (
      <Text
        selectable
        // A label on a Text replaces its content for screen readers, so it carries the path too.
        accessibilityLabel={`${label}, ${repository.rootPath}`}
        className="px-3 font-mono text-sm text-foreground-muted"
      >
        {repository.rootPath}
      </Text>
    );
  }
  return (
    <AppTextInput
      accessibilityLabel={label}
      className="min-h-11 rounded-xl bg-card px-3 text-base text-foreground"
      value={repository.rootPath}
      editable={!disabled}
      autoCapitalize="none"
      autoCorrect={false}
      placeholder={placeholder}
      onChangeText={onChangeText}
    />
  );
}
