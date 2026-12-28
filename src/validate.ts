import * as core from '@actions/core'
import { Ajv, type AnySchemaObject, type Plugin } from 'ajv'
import { Ajv2019 } from 'ajv/dist/2019.js'
import { Ajv2020 } from 'ajv/dist/2020.js'
import draft07MetaSchema from 'ajv/dist/refs/json-schema-draft-07.json' with { type: 'json' }
import addFormatsPlugin, { type FormatsPluginOptions } from 'ajv-formats'
import { readFileSync } from 'fs'
import { downloadSchema } from './schema.js'

// The ajv-formats default export loses its call signature under NodeNext
// module resolution (https://github.com/ajv-validator/ajv-formats/issues/153).
const addFormats = addFormatsPlugin as unknown as Plugin<FormatsPluginOptions>

export interface FileResult {
  file: string
  errors: string[]
}

// Meta-schemas are not enforced, so there is nothing to download.
// json-schema.org refuses some clients, GitHub-hosted runners among them.
const META_SCHEMA_URI =
  /^https?:\/\/json-schema\.org\/(draft(-0[0-9]|\/20[0-9-]+)\/)?((hyper-)?schema|links)#?$/

const DRAFT_URI =
  /^https?:\/\/json-schema\.org\/(?:draft\/)?(draft-0[0-9]|2019-09|2020-12)\/(?:hyper-)?schema#?$/

/**
 * The draft a schema declares. draft-04, 06 and 07 are all validated as
 * draft-07, so they count as one. A custom `$schema` is removed from the schema,
 * as its meta-schema is not enforced.
 */
function declaredDraft(schema: AnySchemaObject) {
  const draft = DRAFT_URI.exec(String(schema.$schema))?.[1]
  if (!draft) delete schema.$schema

  return draft && /^draft-0[467]$/.test(draft) ? 'draft-07' : draft
}

/**
 * Validate JSON Files.
 *
 * @param {string[]} files JSON to validate.
 * @param {object} schema JSON schema to validate against.
 * @param {boolean} strict Whether to strictly validate the JSON.
 * @param {string} schemaUri The URL the schema was downloaded from, if any.
 * @returns {Promise<FileResult[]>} Resolves with per-file validation results.
 */
export async function validateFiles(
  files: string[],
  schema: Record<string, unknown> | null,
  strict: boolean,
  schemaUri?: string
): Promise<FileResult[]> {
  // Without a schema, files only have to be JSON
  const root: AnySchemaObject = { ...schema }
  const draft = declaredDraft(root) ?? 'draft-07'

  // Relative references resolve from the URL the schema was downloaded from
  if (schemaUri) root.$id = new URL(root.$id ?? '', schemaUri).href

  const loadSchema = async (uri: string): Promise<AnySchemaObject> => {
    if (META_SCHEMA_URI.test(uri)) return {}

    const referenced = JSON.parse(await downloadSchema(uri)) as AnySchemaObject
    const other = declaredDraft(referenced)

    // Its keywords would be ignored or misread. Only the 2020-12 class cannot
    // evaluate draft-07 ones.
    const compatible =
      !other || other === draft || (other === 'draft-07' && draft !== '2020-12')

    if (!compatible) {
      throw new Error(
        `Unsupported mix of JSON Schema drafts: ${uri} declares ${referenced.$schema}, which cannot be referenced from a schema validated as ${draft}. A schema without $schema is draft-07.`
      )
    }

    return referenced
  }

  const Validator =
    draft === '2020-12' ? Ajv2020 : draft === '2019-09' ? Ajv2019 : Ajv
  const ajv = new Validator({ strict, loadSchema })
  addFormats(ajv)
  // Only the draft-07 class bundles it
  if (Validator !== Ajv) ajv.addMetaSchema(draft07MetaSchema)
  const validate = await ajv.compileAsync(root)

  const results: FileResult[] = []
  for (const file of files) {
    try {
      const data = JSON.parse(readFileSync(file, 'utf-8'))
      const isValid = validate(data)
      core.debug(`Validation result for ${file}: ${isValid}`)

      if (!isValid) {
        throw new Error(ajv.errorsText(validate.errors))
      }

      results.push({ file, errors: [] })
    } catch (error) {
      results.push({ file, errors: [(error as Error).message] })
    }
  }

  return results
}
