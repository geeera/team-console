/**
 * A GraphQL document for `POST /graphql`. Built only by `githubGraphql`, which takes no interpolation: the query text
 * is fixed in our code and every value travels as a variable, so no caller can splice a string into a query.
 */
export type GitHubGraphqlDocument = string & { readonly [githubGraphqlBrand]: true };

declare const githubGraphqlBrand: unique symbol;

/** A variable's value: GraphQL scalars only. */
export type GitHubGraphqlVariable = string | number | boolean | null;

export type GitHubGraphqlVariables = Readonly<Record<string, GitHubGraphqlVariable>>;

/** Tagged template without values: githubGraphql`query($owner: String!) { … }`. */
export function githubGraphql(
  literals: TemplateStringsArray,
  ...values: readonly never[]
): GitHubGraphqlDocument {
  if (values.length > 0 || literals.length !== 1) {
    throw new Error('a GraphQL document takes no interpolation: pass values as variables');
  }
  const text = (literals[0] ?? '').trim();
  if (text === '') {
    throw new Error('a GraphQL document is not empty');
  }
  return text as GitHubGraphqlDocument;
}
