import { Directory } from 'expo-file-system';
export async function saveMarkdown(content: string) {
  const destination = await Directory.pickDirectoryAsync();
  const file = destination.createFile('blurt-expressions-' + Date.now() + '.md', 'text/markdown');
  file.write(content);
}
