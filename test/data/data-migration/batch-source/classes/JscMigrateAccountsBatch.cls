public with sharing class JscMigrateAccountsBatch implements Database.Batchable<SObject> {
    public Database.QueryLocator start(Database.BatchableContext ctx) {
        return Database.getQueryLocator([SELECT Id FROM Account WHERE Name LIKE 'JSC Migrate %']);
    }

    public void execute(Database.BatchableContext ctx, List<Account> scope) {
        for (Account acc : scope) {
            acc.Description = 'Migrated';
        }
        update scope;
    }

    public void finish(Database.BatchableContext ctx) {
        return;
    }
}
