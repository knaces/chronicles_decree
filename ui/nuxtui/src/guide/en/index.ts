/** The guide in English, by file name. */
export default import.meta.glob<string>('./*.md', { eager: true, query: '?raw', import: 'default' });
